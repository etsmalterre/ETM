import { useState, useMemo, useEffect, useCallback, useRef, type ReactNode, type ComponentType } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueries, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { ADRESSE_A_DEFINIR_BLOQUE, AdresseADefinirNotice } from '@/components/shared/AdresseADefinirNotice'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import { useHasPermission } from '@/contexts/PermissionsContext'
import {
  ShoppingCart,
  Search,
  Loader2,
  AlertCircle,
  MapPin,
  MapPinOff,
  Info,
  History,
  Pencil,
  Plus,
  X,
  Save,
  Trash2,
  MessageSquare,
  AlertTriangle,
  CheckCircle2,
  CornerDownRight,
  Check,
  Eye,
  Clock,
  Package,
  Link2,
  ChevronRight,
  Unlink,
  Printer,
  AtSign,
  FileText,
  FileCheck2,
  ReceiptText,
  Calculator,
  Upload,
  Layers,
  Box,
  Lock,
  LockOpen,
  Sparkles,
  Droplets,
  Hourglass,
  Mail,
  ClipboardList,
  Truck,
  Gift,
  Boxes,
  FileSignature,
  Percent,
  Barcode,
  BadgeEuro,
  FlaskConical,
} from 'lucide-react'
import { ML_NON_FACTURES_PERMISSION, MlNonFacturesDialog } from '@/components/shared/MlNonFactures'
import { DestockageBadge } from '@/components/stock/Destockage'
import { PrixDestockageBandeau, prixEgaux, type PrixDestockage } from '@/components/commandes/PrixDestockageBandeau'
import { KnitIcon } from '@/components/icons/KnitIcon'
import { TmRollIcon } from '@/components/icons/TmRollIcon'
import { FiniRollIcon } from '@/components/icons/FiniRollIcon'
import { BobineIcon } from '@/components/icons/BobineIcon'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { PopoverSelect, SearchableCombobox } from '@/components/ui/popover-select'
import { Tooltip } from '@/components/ui/tooltip'
import { RollDefautsIcon, RollObservationsIcon, defautsFini, observationsFini } from '@/components/stock/RollNoteIcons'
import { CaseACocher, RollTable, type RollTableColumn } from '@/components/stock/RollTable'
import type { RollNoteDefect } from '@/components/shared/RollNotes'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { useAutoSelectFirst } from '@/hooks/useAutoSelectFirst'
import { ImprimerBlDivers } from '@/components/expeditions/ImprimerBlDivers'
import { SendEmailDialog } from '@/components/email/SendEmailDialog'
import { cn } from '@/lib/utils'
import { LineStat, SOULIGNE_INFO } from '@/components/commandes/LineStat'
import { formatHfsqlDate, hfsqlDateToInput, inputDateToHfsql } from '@/lib/dates'
import { UrgenceChoix, URGENCE_VIDE, urgenceSaisieManque, type UrgenceSaisie } from '@/components/sst/Urgence'
import { UrgenceIcon } from '@/components/sst/UrgenceIcon'
import { fmtNum } from '@/lib/format'
import { apiFetch, API_URL } from '@/lib/api'
import { invalidateCommandeClientCaches, invalidateStockCaches, invalidateSstCommandeCaches } from '@/lib/cache-sync'
import { postEmail } from '@/lib/email'
import { EtatPill } from '@/lib/etat-stock-fini'
import { ClotureRefuseeDialog, estRefusCloture, piecesALiberer, type RefusCloture } from '@/components/commandes/ClotureRefusee'
import { AvancementPill, EtatLigneTag, StatutLignePill, STATUT_LIGNE_META, ORDRE_ETATS_LIGNE, type EtatLigneClient, type StatutLigneClient } from '@/lib/statut-ligne-client'
import { SmartSearchInput, filterRowsByTags, type SearchTagDef } from '@/components/stock/SmartSearchInput'
import { EtiquettesSpTab } from '@/components/etiquettes/EtiquettesSpTab'
import { FilEnStockZone, FilLigneTab, filLigneQueryKey, tricoteursPrets, useFilLigne, type FilPayload } from '@/components/fils/FilLigneTab'
import { AffecteGauge, CartePoids, type PartPoids } from '@/components/commandes/ReservationParts'
import { EcruLigneZone, PieceEcruLigne, PiecesEcruCarte, ecruAEnnoblir, ecruATransferer, lieuxAEnnoblir, matiereEcruQueryKey, useMatiereEcru, type LieuEnnoblisseur } from '@/components/commandes/EcruLigneZone'
import { BoutonsCommande, ZoneLigne, zoneActionClass } from '@/components/commandes/ZonesLigne'
import { GESTES_TROP_TARD, LancementLabel, PlanifierBouton, UrgencePrevueBouton, UrgencePrevueLabel, type EtapeLancement, type UrgenceApresTricotage, type UrgencePrevue } from '@/components/commandes/LancementLigne'
import { TeintureGroupee } from '@/components/commandes/TeintureGroupee'
import { LotsFilPicker, LotsFilLecture, couvertureFils, avecLignesJointes, type ChoixLots, type FilALancer } from '@/components/fils/LotsFilPicker'
import { RappelButton } from '@/components/rappels/RappelButton'
import { useSujetTricobot } from '@/components/tricobot/sujet-ouvert'

// ── Types ──────────────────────────────────────────────


/** Which printable/emailable document the header menus target.
 *  'donation-valeur' (the "Calcul de la valeur" of the attached pieces) only
 *  exists on donation orders. */
type CommandeDocKind = 'confirmation' | 'proforma' | 'donation-valeur'

/** API path segment per document — '' is the confirmation de commande, which
 *  hangs directly off /commandes-client/:id. */
const DOC_PATH: Record<CommandeDocKind, string> = {
  confirmation: '',
  proforma: '/proforma',
  'donation-valeur': '/donation-valeur',
}

interface CommandeListRow {
  IDcommande_client: number
  /** « En préparation » until « Valider la commande » (API lib/preparation-commande.ts): red, « à préparer » */
  en_preparation?: boolean
  IDclient: number
  numero: number | null
  date_commande: string | null
  est_soldee: number
  client_nom: string
  /** where it stands: its least advanced line still to deliver (API avancementCommande); null = no line */
  avancement: EtatLigneClient | null
  /** what there is to do and when (API lib/urgence-commande-client.ts); null = neutral */
  urgence: UrgenceCommande | null
  /** the order's mode d'expédition; « en une fois »: when it leaves (latest D still to ship, null = a line has no date) */
  expedition_groupee?: boolean
  depart_commande?: string | null
  /** distinct statuses of its lines (a soldée order: ['soldee']), for the search tags */
  etats_lignes: EtatLigneClient[]
  total_eur: number
  total_qte: number
  nb_lignes: number
  earliest_delivery: string | null
}

type NiveauUrgence = 'rouge' | 'ambre'
interface UrgenceCommande { niveau: NiveauUrgence; raison: string }

interface LigneCommande {
  IDligne_commande_client: number
  IDcommande_client: number
  type: number // 1=écru, 2=fini, 3=divers
  IDreference: number
  IDcolori: number
  /** Divers (type 3) only — the two ref_divers variation axes that, with
   *  IDreference, identify the exact article the line ships. */
  IDVariation1: number
  IDVariation2: number
  variation1_label: string | null
  variation2_label: string | null
  quantite: number
  unite: number
  unite_label: string
  prix: number
  poids: number
  /** Rolls the quantity represents, sized like the Fiche tarif (API lib/rouleaux-estimes.ts); null = no roll weight. */
  rouleaux_estimes?: { nb: number; taille: number; poids_rouleau: number; rendement: number; ref_ecru: string | null } | null
  /** the earliest date it can be ready, from where its matter sits (API lib/delai-au-plus-tot.ts); null = divers / closed */
  au_plus_tot?: AuPlusTot | null
  /** D (YYYYMMDD): the line is ready to ship on it, whatever the mode (doctrine des délais §8) */
  date_livraison: string | null
  /** the engagement: the first D ever given, frozen by the API; null on lines older than 2026-10-11 */
  delai_initial: string | null
  /** the line's départ: dès que prête, or when the client calls (API lib/mode-expedition.ts) */
  mode_livraison: ModeLivraison
  /** the launch date of the next step (API lib/lancement-ligne.ts): a line « à lancer » waits, neutral, until then */
  date_lancement: string | null
  /** what waits for that date: the drawer tab where it was planned */
  etape_lancement: EtapeLancement | null
  /** the earliest ready date if launched on date_lancement (YYYYMMDD); after date_livraison = planned too late */
  prete_si_lance_le?: string | null
  /** the launch is planned « en urgence » (API lib/lancement-ligne.ts): the date to ask of the partner and
   *  whether the client's date then holds; null = none planned, or none needed any more */
  urgence_prevue?: UrgencePrevue | null
  /** « en tricotage »: the urgency its dyeing can be planned with, without a launch date (LIVA #1396);
   *  null when there is none to plan and none planned */
  urgence_apres_tricotage?: UrgenceApresTricotage | null
  /** the timeline from the launch date still to come (the wait, then the steps, with the planned urgency
   *  while it holds); null without one */
  au_plus_tot_planifie?: AuPlusTot | null
  /** the line's own colour on the order list's rule */
  urgence: 'rouge' | 'ambre' | null
  /** a ready line « sur appel »: the day the client is to be chased, YYYYMMDD (API relanceAppelLe) */
  relance_appel_le?: string | null
  commentaire: string | null
  ref_label: string | null
  ref_kind: 'ecru' | 'fini' | 'divers' | null
  colori_reference: string | null
  /** the étude coloris the line waits for (no coloris yet) or came from (API lib/etude-ligne-client.ts) */
  IDetude_col: number
  etude: EtudeLigne | null
  montant: number
  nb_rolls: number
  total_metrage: number
  total_poids: number
  affecte: number
  /** The gauge's stages in the line's unit: shipped, ready, at the dyer, being knitted, yarn reserved. */
  avancement?: { expedie: number; pret: number; ennoblissement: number; tricotage: number; fil: number }
  expedie: number
  /** computed status (API lib/statut-ligne-client.ts), never written to commentaire */
  statut: StatutLigneClient | null
}

/** A line's départ (API lib/mode-expedition.ts departLigne). */
type ModeLivraison = 'des_que_prete' | 'date_exacte' | 'sur_appel'

/** Who holds the étude now (API etatEtude): the client for its type, the lab, the client for its answer, or nobody. */
type AttenteEtude = 'type' | 'labo' | 'client' | 'acceptee' | 'annulee'
interface EtudeLigne {
  id: number
  libelle: string
  attente: AttenteEtude
  /** YYYYMMDD: since when the holder holds it (the type received, the soumission, the refusal) */
  depuis: string | null
  /** YYYYMMDD: the day we must chase */
  relance_le: string | null
  derniere_relance: string | null
}
/** A fini line waiting for its étude coloris: it points at one and has no coloris yet (API attendEtude). */
const attendEtude = (l: { type: number; IDetude_col: number; IDcolori: number }) => l.type === 2 && l.IDetude_col > 0 && !l.IDcolori
/** …and still without a date: it takes none before its coloris is accepted (API dateEnEtude, Vincent
 *  2026-11-27) — validated as it is, left out of every « date à donner » count and of the common date. */
const sansDateEnEtude = (l: { type: number; IDetude_col: number; IDcolori: number; date_livraison: string | null }) => attendEtude(l) && !l.date_livraison
const ATTENTE_ETUDE_LABEL: Record<AttenteEtude, string> = {
  type: 'attente du type',
  labo: 'attente ennoblisseur',
  client: 'soumis au client',
  acceptee: 'acceptée',
  annulee: 'annulée',
}

interface AuPlusTot {
  date: string
  etapes: {
    libelle: string; du: string; au: string; jours: number; estime?: boolean
    /** the partner holding the matter on a launched order, its délai, and whether that délai is past */
    partenaire?: string | null; delai?: string | null; depasse?: boolean
    /** that partner's first délai on its order, and how many working days its current one is behind (LIVA #1364) */
    engagement?: string | null; retard?: number
    /** the urgency asked of that partner and still awaiting its answer, on a step with or without a délai
     *  (API lib/urgence-sst.ts), YYYYMMDD */
    urgence?: { demandeeLe: string; reponseAttendue: string; aRelancer: boolean; dateSouhaitee?: string | null }
    /** a step still to launch, shortened to the date we plan to ask of the partner with the order */
    urgencePrevue?: boolean
  }[]
  /** part of the quantity has no matter reserved */
  sansMatiere: boolean
  /** working days between this date and the date retained, null without one */
  marge?: number | null
  /** the order is validated: no Malterre reserve, read in margin / delay (Vincent 2026-11-02) */
  en_cours?: boolean
  /** how the doctrine (§4) would spend that margin: proposed, never written */
  plan?: {
    marge: number
    attenteEcru: number
    ennoblirLe: string | null
  } | null
}

const fmtJours = (n: number) => `${String(n).replace('.', ',')} j`
/** One swatch per step: the gauge's greens for the matter's stages, Malterre's blue for its reserve, amber
 *  for the margin (Vincent 2026-10-29: temporary, still to spread at the launches). */
/** A delay: the engagement passed, or a partner past its délai (Vincent 2026-11-02). */
const COULEUR_RETARD = '#dc2626'
/** …an estimated delay while the partner's answer to an urgency is awaited: nothing to do, neutral. */
const COULEUR_ATTENTE = '#a1a1aa'

/** The urgency asked of a partner on a step of the earliest date still without a délai (the knitting). */
function urgenceEtape(a: AuPlusTot | null | undefined) {
  return a?.etapes.find((e) => e.urgence)?.urgence ?? null
}
/** The wait before a launch date still to come (API ETAPE_ATTENTE): the first step of a planned timeline. */
const ETAPE_ATTENTE = 'Attente du lancement'
const COULEUR_ETAPE: Record<string, string> = {
  [ETAPE_ATTENTE]: '#e4e4e7',
  Fil: '#bbf7d0', Tricotage: '#86efac', Ennoblissement: '#4ade80', 'Contrôle qualité': '#22c55e', 'Réserve Malterre': 'hsl(var(--primary))', Marge: '#f59e0b',
}

/** The hover of a line's date (Vincent 2026-10-29: designed like the gauge's): the date given, its
 *  engagement and how the order leaves, then the earliest date as a timeline of its steps. */
function DelaiLigneDetail({ auPlusTot: a, entete, lanceeAujourdhui }: {
  /** the timeline shown: from today, or from the line's launch date when one is to come */
  auPlusTot: AuPlusTot | null | undefined
  /** the date given and its context; absent = the line has no date yet (earliest date only) */
  entete?: { date: string; lignes: string[]; /** what to do about a red date */ alerte?: string }
  /** a timeline from a launch date to come: the date it would be ready if launched today (YYYYMMDD) */
  lanceeAujourdhui?: string | null
}) {
  // A delay resting on a step nobody gave a délai for is an estimate (Vincent 2026-11-16): the
  // partner's standard from today, which slides every morning. And while an urgency asked of that
  // partner awaits its answer, there is nothing to do at Malterre: the delay reads neutral.
  const estime = !!a?.etapes.some((e) => e.estime)
  const urgence = urgenceEtape(a)
  const enAttente = !!urgence && !urgence.aRelancer
  return (
    <div className="w-max min-w-[260px] max-w-[340px] py-1 font-normal">
      {entete && (
        <>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Prête le</p>
          <p className="text-sm font-semibold tabular-nums">{formatHfsqlDate(entete.date)}</p>
          {entete.lignes.map((l) => <p key={l} className="text-xs text-muted-foreground">{l}</p>)}
          {entete.alerte && <p className="mt-1 text-xs font-medium text-red-600">{entete.alerte}</p>}
        </>
      )}
      {a && (
        <div className={cn(entete && 'mt-2 pt-2 border-t border-border/60')}>
          {/* The gap between the two dates, read downwards, « Prête le » → gap → « Prête au plus tôt » → its
              steps (Vincent 2026-10-29). Negative = « Retard », red (Vincent 2026-11-02). */}
          {entete && a.marge != null && a.marge !== 0 && (
            <div className="mb-2 flex items-center gap-2 text-xs tabular-nums">
              <span className="h-2.5 w-2.5 rounded-sm flex-shrink-0" style={{ backgroundColor: a.marge < 0 ? (enAttente ? COULEUR_ATTENTE : COULEUR_RETARD) : COULEUR_ETAPE.Marge, boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.08)' }} />
              <span className={cn('flex-1', a.marge < 0 && (enAttente ? 'font-medium' : 'text-red-600 font-medium'))}>
                {a.marge < 0 ? (estime ? 'Retard estimé' : 'Retard') : 'Marge'}
              </span>
              {a.marge > 0 && <span className="text-muted-foreground">{formatHfsqlDate(a.date).slice(0, 5)} → {formatHfsqlDate(entete.date).slice(0, 5)}</span>}
              <span className={cn('w-10 text-right font-semibold', a.marge < 0 && !enAttente && 'text-red-600')}>{fmtJours(Math.abs(a.marge))}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Prête au plus tôt</p>
            <p className={cn('tabular-nums', entete ? 'text-xs font-semibold' : 'text-sm font-semibold')}>{formatHfsqlDate(a.date)}</p>
          </div>
          {a.etapes.length === 0 ? (
            <p className="mt-1 text-xs text-green-700">Toute la matière est prête</p>
          ) : (
            <div className="mt-1.5 space-y-1">
              {/* Latest step on top, read from the date down to today (Vincent 2026-10-29). */}
              {[...a.etapes].reverse().map((e) => (
                <div key={e.libelle}>
                <div className="flex items-center gap-2 text-xs tabular-nums">
                  {/* A partner past its délai: red swatch, read from that délai to today (« if it delivers today »). */}
                  <span className="h-2.5 w-2.5 rounded-sm flex-shrink-0" style={{ backgroundColor: e.depasse ? COULEUR_RETARD : (COULEUR_ETAPE[e.libelle] ?? '#e4e4e7'), boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.08)' }} />
                  <span className="flex-1">{e.libelle}{e.estime && <span className="text-muted-foreground"> (estimé)</span>}</span>
                  <span className="text-muted-foreground">{formatHfsqlDate(e.depasse && e.delai ? e.delai : e.du).slice(0, 5)} → {formatHfsqlDate(e.au).slice(0, 5)}</span>
                  <span className={cn('w-10 text-right font-semibold', e.jours < 0 && 'text-amber-700')}>{fmtJours(e.jours)}</span>
                </div>
                {/* The partner pushed its délai back after its engagement (LIVA #1364). */}
                {!!e.retard && e.retard > 0 && (
                  <p className="pl-[18px] text-[11px] font-medium text-red-600">
                    Retard {e.libelle === 'Fil' ? 'fournisseur' : e.libelle === 'Tricotage' ? 'tricoteur' : 'ennoblisseur'}{e.partenaire ? ` ${e.partenaire}` : ''} : {fmtJours(e.retard)}
                    {e.engagement && <span className="font-normal text-muted-foreground"> (engagement {formatHfsqlDate(e.engagement).slice(0, 5)})</span>}
                  </p>
                )}
                {/* An urgency only PLANNED with the launch (Vincent 2026-11-23): the step is shortened to the
                    date we will ask with the order. Same place and grammar as the urgency asked, below. */}
                {e.urgencePrevue && (
                  <p className="flex items-center gap-1.5 pl-[18px] text-[11px] text-muted-foreground">
                    <CornerDownRight className="h-3 w-3 flex-shrink-0 text-muted-foreground/60" aria-hidden />
                    <UrgenceIcon />
                    <span>Urgence prévue</span>
                  </p>
                )}
                {/* An urgency asked of that partner (Vincent 2026-11-16): a detail OF THIS STEP, so indented
                    under its label behind a « ↳ », then the siren and « Urgence demandée » alone (Vincent
                    2026-11-24: the step already ends on the date wished); overdue, the action. */}
                {e.urgence && (
                  <p className={cn('flex items-center gap-1.5 pl-[18px] text-[11px]', e.urgence.aRelancer ? 'font-medium text-red-600' : 'text-muted-foreground')}>
                    <CornerDownRight className="h-3 w-3 flex-shrink-0 text-muted-foreground/60" aria-hidden />
                    <UrgenceIcon />
                    <span>
                      Urgence demandée
                      {e.urgence.aRelancer ? `, sans réponse : relancer${e.partenaire ? ` ${e.partenaire}` : ''}` : ''}
                    </span>
                  </p>
                )}
                </div>
              ))}
              {/* Planned to launch later: what launching today would give (the first gesture when too late). */}
              {lanceeAujourdhui && lanceeAujourdhui !== a.date && (
                <p className="pt-0.5 text-xs text-muted-foreground tabular-nums">Lancée aujourd’hui : prête le {formatHfsqlDate(lanceeAujourdhui)}</p>
              )}
              <p className="pt-0.5 text-[10px] text-muted-foreground">En jours ouvrés, fermetures des partenaires comprises</p>
            </div>
          )}
          {a.sansMatiere && (
            <p className="mt-1.5 pt-1.5 border-t border-border/60 flex items-center gap-1.5 text-xs text-amber-700">
              <Info className="h-3.5 w-3.5 flex-shrink-0" />Réservez de la matière pour améliorer ce délai
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** How an order leaves (API lib/mode-expedition.ts, Vincent 2026-10-30): the ORDER only says « expédier
 *  toutes les lignes ensemble » (one date on its lines); the DÉPART is each line's. */
const DEPARTS_LIGNE: { mode: ModeLivraison; label: string; court: string; aide: string }[] = [
  { mode: 'des_que_prete', label: 'Dès que prête', court: 'Dès que prête', aide: 'Expédiée dès qu’elle est prête, au plus tard le jour de la date' },
  { mode: 'date_exacte', label: 'Date exacte', court: 'Date exacte', aide: 'Expédiée le jour de la date, jamais avant : rouge ce jour-là' },
  { mode: 'sur_appel', label: 'Sur appel du client', court: 'Sur appel', aide: 'Prête à la date, expédiée quand le client appelle' },
]
interface Expedition { groupee: boolean }

/** The order's sentence (Info, list): only when its lines leave together. */
function phraseEnsemble(depart: string | null): string {
  return `Toutes les lignes ensemble${depart ? `, le ${formatHfsqlDate(depart)}` : ''}`
}

function expeditionDe(c: Pick<CommandeDetail, 'expedition_groupee'>): Expedition {
  return { groupee: !!c.expedition_groupee }
}

const IMPUTABLES: { id: 'malterre' | 'client' | 'partenaire'; label: string }[] = [
  { id: 'malterre', label: 'Malterre' },
  { id: 'client', label: 'Client' },
  { id: 'partenaire', label: 'Partenaire' },
]

/** Days from one YYYYMMDD to another (positive = later). */
function joursEntre(de: string, a: string): number {
  const d = (x: string) => Date.UTC(+x.slice(0, 4), +x.slice(4, 6) - 1, +x.slice(6, 8))
  return Math.round((d(a) - d(de)) / 86_400_000)
}

interface RollLite {
  id: number
  numero: string | null
  lot: string | null
  poids: number | null
  metrage: number | null
  coloris_reference: string | null
  magasin_nom: string | null
  second_choix: number | null
  observations: string | null
  /** Fini only — the ennoblisseur's defect report (stock_fini.observation_sst). */
  observation_sst: string | null
  /** Fini only — the knitter's notes on the source écru piece(s) (#1424), read by the API. */
  observations_tricoteur?: string | null
  defauts_tricoteur?: string | null
  /** Fini only — « Ml non facturés » + motif (components/shared/MlNonFactures). */
  ml_non_factures?: number
  ml_non_factures_motif?: string | null
  /** Fini only — in déstockage, with its discount (components/stock/Destockage.tsx). */
  destockage?: number
  destockage_remise?: number
  destockage_motif?: string
  /** Fini only — its lot's sheet in Qualité › Suivi lots (0 = none). */
  idsuivilot?: number
  etat_label: string | null
  /** Roll already shipped — affectation locked, no "Retirer" action. */
  expedie: boolean
  /** Only « Validé » fini rolls can be shipped (#1235); écru is always true. */
  expediable: boolean
}

const ROLL_NON_VALIDE_TITLE = 'Seuls les rouleaux validés peuvent être expédiés'

interface AffectationPayload {
  kind: 'ecru' | 'fini' | 'none'
  unite: number
  unite_label: string
  dim: 'metrage' | 'poids'
  target_qty: number
  /** Combined affecté (rolls + écru×rendement + tricotage allocations) in the
   *  line's dim — the "854 / 800 Ml" legacy gauge. */
  affecte_total: number
  linked: RollLite[]
  available: RollLite[]
  /** Set when rolls in déstockage are reserved to the line. */
  prix_destockage?: PrixDestockage | null
}

interface SupplyTricoRow {
  id: number
  commande_id: number
  date_commande: string | null
  sous_traitant_nom: string | null
  date_livraison: string | null
  etat_label: string
  poids_disponible: number
  poids_affecte: number
  metrage_potentiel: number
  /** écru kg the order still brings that no client line holds: what this line can reserve on it */
  pour_stock?: number
  /** the knitting line's quantity, kg */
  quantite: number
  /** « Toute la commande »: every knitted piece goes to this line (API lib/repartition-tricotage.ts) */
  toute_commande: boolean
  /** the knitter brings the yarn: the only knitting orders a share is typed on (API lib/parts-tricotage.ts) */
  entree?: boolean
  /** kg of the order's pieces the line already holds, and what is still to come to it */
  poids_recu?: number
  poids_reste?: number
  metrage_reste?: number
  /** the other client lines' reservations on this knitting order */
  autres_reservations: { ligne_id?: number; client_nom: string | null; commande_numero: number | null; article?: string | null; poids: number; toute_commande: boolean }[]
}
interface SupplyEnnoRow {
  id: number
  commande_id: number
  date_commande: string | null
  sous_traitant_nom: string | null
  date_livraison: string | null
  etat_label: string
  qte_disponible: number
  qte_affecte: number
}
interface SupplyPayload {
  applicable: boolean
  tricotage: SupplyTricoRow[]
  ennoblissement: SupplyEnnoRow[]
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
  /** The legacy « À définir » placeholder (LIVA #1189), flagged by the API. */
  a_definir?: boolean
}

interface AdresseLookup extends AdresseLite {
  est_defaut: number
  est_defaut_facturation: number
  est_defaut_livraison: number
}

// LIVA #1189 — « À définir » is a DELIVERY choice only, pinned first. The
// lookup appends it when asked with `a_definir=1`; the API then refuses the
// BL and the demande de transport until the avis gets a real address.
function realAdresses<T extends AdresseLite>(list: T[]): T[] {
  return list.filter((a) => !a.a_definir)
}
function livraisonAdresses<T extends AdresseLite>(list: T[]): T[] {
  return [...list.filter((a) => a.a_definir), ...realAdresses(list)]
}

// Canonical AdresseLookup → PopoverSelect option mapper (mps_designer §11bis).
// `description` renders the full address (street · postal city · pays) under the
// name on each popover row so the user can verify the pick at a glance.
function adresseOption(a: AdresseLookup) {
  if (a.a_definir) return { id: a.IDadresse, primary: 'À définir', description: 'Adresse communiquée plus tard — le BL attendra' }
  const street = [a.adresse1, a.adresse2, a.adresse3].filter(Boolean).join(' · ')
  const cityLine = [a.cp, a.ville].filter(Boolean).join(' ')
  const descLines = [street, cityLine, a.pays || ''].filter((s) => s.trim().length > 0)
  return {
    id: a.IDadresse,
    primary: a.nom || `Adresse #${a.IDadresse}`,
    secondary: a.ville ?? undefined,
    description: descLines.length > 0 ? descLines.join('\n') : undefined,
  }
}

interface CommandeDetail {
  IDcommande_client: number
  IDclient: number
  client_nom: string
  /** "Fiche client" — client.commentaire: customer-specific handling notes
   *  (procedures, contrôle rules…) surfaced on every commande like legacy. */
  client_fiche: string | null
  /** days after the délai before a ready « sur appel » line turns red (Clients › Gestion, default 120) */
  relance_sur_appel: number
  numero: number | null
  date_commande: string | null
  ref_client: string | null
  IDadresse_livraison: number
  IDadresse_facturation: number
  IDmode_paiement: number
  IDecheance: number
  commentaire: string | null
  commentaire_interne: string | null
  observations_facturation: string | null
  est_soldee: number
  donation: number
  /** « En préparation » until « Valider la commande » (doctrine des délais §5 ter): free editing, nothing leaves */
  en_preparation: boolean
  validee_le: string | null
  validee_par: string | null
  /** « expédier toutes les lignes ensemble » (API lib/mode-expedition.ts, Info › Expédition) */
  expedition_groupee: boolean
  /** Stock pieces attached via IDcommande_donation (donation orders only). */
  nb_donation_pieces: number
  remise: number
  frais_port: number
  IDdossier: number
  adresse_livraison: AdresseLite | null
  adresse_facturation: AdresseLite | null
  lignes: LigneCommande[]
  tombe_metier: TombeMetierRow[]
}

interface TombeMetierRow { IDref_ecru: number; ref_label: string; coloris_label: string; poids_kg: number }

/** A stock piece attached (or attachable) to a donation commande — écru
 *  (tombé de métier) or fini, keyed by its stock table id. */
interface DonationPiece {
  id: number
  ref_label: string | null
  coloris_reference: string | null
  numero: string | null
  poids: number
  metrage: number
  lot: string | null
  date_saisie: string | null
  second_choix: number
  observations: string | null
  defauts: string | null
  attached: 0 | 1
}
interface DonationPayload { ecru: DonationPiece[]; fini: DonationPiece[] }

interface ClientLite { IDclient: number; nom: string; IDmode_paiement?: number; IDecheance?: number }
interface ModePaiement { IDmode_paiement: number; libelle: string }
interface Echeance { IDecheance: number; libelle: string }
interface RefEcru { IDref_ecru: number; reference: string; /** the client's selling unit (API refs-ecru lookup): 1 Kg, 3 Ml when sold by the metre (#1355) */ unite_vente?: number }
interface RefFini { IDref_fini: number; reference: string; designation: string; avec_teinture: number
  /** the client's selling unit for it (API prixUnitOf): 3 Ml, 1 Kg (Sigvaris, #1253) */
  unite_vente?: number }
/** ref_divers catalog row (from the shared /expeditions/divers lookup — it
 *  carries the two variation-axis labels the line form needs). */
interface RefDivers {
  IDref_divers: number
  designation: string
  unite: number
  unite_label: string
  archive: number
  sTypeVariation1: string
  sTypeVariation2: string
}
interface RefDiversVariation {
  IDref_divers_variation: number
  designation: string
  niveau: number
}
/** The units of an order line (`ligne_commande_client.unite`), as the line dialog names them. */
const UNITES_LIGNE = [{ id: 1, primary: 'Kg' }, { id: 3, primary: 'Ml' }, { id: 4, primary: 'unité' }, { id: 5, primary: 'm²' }]
/** `hors_catalogue` = this coloris is not one the client has registered on the
 *  reference in Clients › Gestion (only ever true for the coloris an existing
 *  line already carries, or when the client has no catalogue on that ref). */
interface ColoriOption { id: number; reference: string; hors_catalogue?: boolean }
interface LinePriceInfo {
  prix: number | null
  unite: number
  unite_label: string
  rollSize: number
  nRolls: number
  cleanQty: number
  exact: boolean
  trancheRolls: number
  nextTrancheRolls: number
  nextTrancheQty: number
  nextTrancheGapQty: number
  nextTranchePrix: number | null
  nearNextTranche: boolean
  priceable: boolean
  /** Which grid priced the line for THIS client on this (référence × coloris):
   *  contrat négocié, coefficient fixe, or the standard catalogue grid. */
  tarif_mode: 'standard' | 'coefficient' | 'contrat'
  coefficient: number
  /** Contract mode with no contract covering today — the line is refused. */
  contrat_expire: boolean
  contrat_date_expiration: string
  blocked: boolean
  blocked_reason: string | null
  /** Set when an associated ref (a côte) takes the band of its molleton line of
   *  the same coloris on this order rather than its own (LIVA #1217). */
  palier_associe: PalierAssocie | null
  /** Rolls in déstockage reserved to the line: the discounted unit price (API lib/destockage.ts). */
  destockage?: { nb: number; quantite: number; remise: number | null; prix: number } | null
}

interface PalierAssocie {
  IDligne_commande_client: number
  reference: string
  coloris: string
  nRolls: number
  trancheRolls: number
}

/** A côte line whose price changes after its molleton changed (LIVA #1217). */
interface CoteARevoir {
  IDligne_commande_client: number
  reference: string
  coloris: string
  quantite: number
  unite: number
  prix_actuel: number
  prix_nouveau: number
  palier_associe: PalierAssocie | null
}

/** The (reference, coloris) of a fini line — what pairs a molleton with its côte. */
type FiniPair = { IDref_fini: number; IDcolori: number }

// ── Shared styling ─────────────────────────────────────

const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring'
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'

// ── Status / phase helpers ─────────────────────────────

// Supply-line état pill — solid hue per sst line status, matching the colors
// used by the Sous-traitants/Commandes phase pills (SST_PHASE_META). Keyed on
// the French label the supply endpoint emits (SSTATUT_LABELS).
const SUPPLY_ETAT_META: Record<string, { solid: string; icon: React.ElementType }> = {
  'En cours': { solid: 'bg-primary border-primary', icon: Clock },
  'Attente délai': { solid: 'bg-yellow-500 border-yellow-500', icon: Hourglass },
  'Non envoyé': { solid: 'bg-slate-500 border-slate-500', icon: Mail },
  // Dyer orders: the step Sous-traitants › Ennoblissement shows (API LIBELLE_ETAPE_COMMANDE), same colours.
  'À envoyer': { solid: 'bg-slate-500 border-slate-500', icon: Mail },
  'En traitement': { solid: 'bg-primary border-primary', icon: Clock },
  'En contrôle': { solid: 'bg-amber-500 border-amber-500', icon: Eye },
  'À clôturer': { solid: 'bg-teal-600 border-teal-600', icon: CheckCircle2 },
}

function SupplyEtatPill({ label }: { label: string | null | undefined }) {
  if (!label) return <span className="text-muted-foreground">—</span>
  const meta = SUPPLY_ETAT_META[label]
  if (!meta) return <span className="text-muted-foreground">{label}</span>
  const Icon = meta.icon
  return (
    <Badge variant="outline" className={cn('text-[10px] py-0 gap-1 border text-white', meta.solid)}>
      <Icon className="h-2.5 w-2.5" />{label}
    </Badge>
  )
}

function lineCardColors(line: LigneCommande) {
  // Fully-reserved → green; some reserved → amber; none → neutral.
  if (line.type === 3) return { border: 'border-l-stone-400/60', iconBg: 'bg-stone-400/10', iconColor: 'text-stone-600' }
  const target = Number(line.quantite) || 0
  const done = target > 0 && line.affecte >= target - 0.001
  if (done) return { border: 'border-l-green-500/60', iconBg: 'bg-green-500/10', iconColor: 'text-green-600' }
  if (line.nb_rolls > 0) return { border: 'border-l-amber-400/60', iconBg: 'bg-amber-400/10', iconColor: 'text-amber-600' }
  return { border: 'border-l-border', iconBg: 'bg-muted', iconColor: 'text-muted-foreground' }
}

// ── Main Page ──────────────────────────────────────────

export function ClientsCommandes() {
  const queryClient = useQueryClient()
  const canMarkDonation = useHasPermission('donation_commande_client')
  // Create / edit / delete commandes + lignes. Without it, no "Nouvelle" and
  // no "Modifier" — the screen is read-only (view-mode workflows stay open).
  const canEditCommandes = useHasPermission('edit_commandes_client')
  // Print / email the facture proforma. Without it the doc menus collapse to
  // their single remaining entry (confirmation de commande) and act directly.
  const canProforma = useHasPermission('proforma_commande_client')
  // Deep link /clients/commandes?commande=<IDcommande_client> (the Superviseur's
  // mail) arrives with the order selected. Consumed once below.
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedCommandeId = (() => {
    const raw = parseInt(searchParams.get('commande') ?? '', 10)
    return isNaN(raw) || raw <= 0 ? null : raw
  })()
  const [selectedId, setSelectedId] = useState<number | null>(linkedCommandeId)
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  // Stays 'open' for a link too: the open list is complete (77 orders under the
  // 200 cap, 2026-09) while 'all' holds only the latest 200 — an old open
  // order would fall off it. A link to an order soldée since falls back to
  // the first row.
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'terminee'>('open')
  useEffect(() => {
    if (searchParams.has('commande')) {
      const next = new URLSearchParams(searchParams)
      next.delete('commande')
      setSearchParams(next, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Counter-pill toggles (mps_designer §41): narrow the list to « à faire » (rouge) / « bientôt » (ambre).
  const [urgenceOn, setUrgenceOn] = useState<Record<NiveauUrgence, boolean>>({ rouge: false, ambre: false })
  // Search-bar tag (a line status, keys of commandeTags): one at a time, picking another replaces it.
  const [activeTags, setActiveTags] = useState<string[]>([])
  const [isEditing, setIsEditing] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [affectationLineId, setAffectationLineId] = useState<number | null>(null)
  // Which document the email dialog targets — null = dialog closed.
  const [emailDoc, setEmailDoc] = useState<CommandeDocKind | null>(null)
  const [autoEditForId, setAutoEditForId] = useState<number | null>(null)
  const [deleteCommandeConfirmOpen, setDeleteCommandeConfirmOpen] = useState(false)
  // Whole-order divers shipment editor (header button, divers orders only).
  const [expGroupeeOpen, setExpGroupeeOpen] = useState(false)

  // Edit-mode header draft.
  const [editDateCommande, setEditDateCommande] = useState('')
  const [editRefClient, setEditRefClient] = useState('')
  const [editCommentaire, setEditCommentaire] = useState('')
  const [editCommentaireInterne, setEditCommentaireInterne] = useState('')
  const [editIDModePaiement, setEditIDModePaiement] = useState(0)
  const [editIDEcheance, setEditIDEcheance] = useState(0)
  const [editRemise, setEditRemise] = useState('')
  const [editFraisPort, setEditFraisPort] = useState('')
  const [editDonation, setEditDonation] = useState(false)
  const [editExpedition, setEditExpedition] = useState<Expedition>({ groupee: false })
  const [editIDAdresseFacturation, setEditIDAdresseFacturation] = useState(0)
  const [editIDAdresseLivraison, setEditIDAdresseLivraison] = useState(0)

  const originalDraftRef = useRef<Record<string, string | number> | null>(null)
  const [linesDirty, setLinesDirty] = useState(false)

  // Debounce search (server-side).
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 250)
    return () => clearTimeout(t)
  }, [searchQuery])

  const { data: commandes, isLoading, isError, error, isFetching } = useQuery<CommandeListRow[]>({
    queryKey: ['commandes-client', statusFilter, debouncedQuery],
    queryFn: () => apiFetch(`/commandes-client?status=${statusFilter}&q=${encodeURIComponent(debouncedQuery)}&limit=200`),
  })

  const { data: detail, isLoading: detailLoading } = useQuery<CommandeDetail>({
    queryKey: ['commande-client', selectedId],
    queryFn: () => apiFetch(`/commandes-client/${selectedId}`),
    enabled: selectedId !== null,
  })
  // Tricobot: « cette commande » = the one selected here.
  useSujetTricobot(
    selectedId !== null
      ? {
          quoi: 'commande client',
          id: selectedId,
          libelle: detail?.IDcommande_client === selectedId ? `N° ${detail.numero ?? selectedId} · ${detail.client_nom}` : undefined,
          lecture: `/commandes-client/${selectedId}`,
        }
      : null,
  )

  useEffect(() => { setAffectationLineId(null) }, [selectedId])

  const invalidateAll = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['commandes-client'] })
    queryClient.invalidateQueries({ queryKey: ['commande-client', selectedId] })
    // Affectation drawers cache the available/linked rolls per line; editing a
    // line (e.g. changing its coloris) changes which rolls are eligible, so the
    // pieces query must be invalidated too or the drawer shows a stale list.
    queryClient.invalidateQueries({ queryKey: ['commande-client-pieces'] })
    // Supply (tricotage/ennoblissement) disponible/affecté depends on roll
    // affectation, so refresh it after any line/affectation mutation too.
    queryClient.invalidateQueries({ queryKey: ['commande-client-supply'] })
    // Donation pieces attached to the selected commande (donation orders).
    queryClient.invalidateQueries({ queryKey: ['commande-client-donation', selectedId] })
  }, [queryClient, selectedId])

  const startEdit = useCallback(() => {
    if (!detail) return
    const snapshot = {
      dateCommande: hfsqlDateToInput(detail.date_commande),
      refClient: detail.ref_client?.trim() ?? '',
      commentaire: detail.commentaire?.trim() ?? '',
      commentaireInterne: detail.commentaire_interne?.trim() ?? '',
      IDmodePaiement: detail.IDmode_paiement ?? 0,
      IDecheance: detail.IDecheance ?? 0,
      remise: detail.remise ? String(detail.remise) : '',
      fraisPort: detail.frais_port ? String(detail.frais_port) : '',
      donation: detail.donation ? 1 : 0,
      expedition: JSON.stringify(expeditionDe(detail)),
      IDadresseFact: detail.IDadresse_facturation ?? 0,
      IDadresseLiv: detail.IDadresse_livraison ?? 0,
    }
    setEditDateCommande(snapshot.dateCommande)
    setEditRefClient(snapshot.refClient)
    setEditCommentaire(snapshot.commentaire)
    setEditCommentaireInterne(snapshot.commentaireInterne)
    setEditIDModePaiement(snapshot.IDmodePaiement)
    setEditIDEcheance(snapshot.IDecheance)
    setEditRemise(snapshot.remise)
    setEditFraisPort(snapshot.fraisPort)
    setEditDonation(snapshot.donation === 1)
    setEditExpedition(expeditionDe(detail))
    setEditIDAdresseFacturation(snapshot.IDadresseFact)
    setEditIDAdresseLivraison(snapshot.IDadresseLiv)
    originalDraftRef.current = snapshot
    setAffectationLineId(null)
    setIsEditing(true)
  }, [detail])

  const cancelEdit = useCallback(() => setIsEditing(false), [])

  const isDirty = useMemo(() => {
    if (!isEditing) return false
    const o = originalDraftRef.current
    if (!o) return false
    if (editDateCommande !== o.dateCommande) return true
    if (editRefClient !== o.refClient) return true
    if (editCommentaire !== o.commentaire) return true
    if (editCommentaireInterne !== o.commentaireInterne) return true
    if (editIDModePaiement !== o.IDmodePaiement) return true
    if (editIDEcheance !== o.IDecheance) return true
    if (editRemise !== o.remise) return true
    if (editFraisPort !== o.fraisPort) return true
    if ((editDonation ? 1 : 0) !== o.donation) return true
    if (JSON.stringify(editExpedition) !== o.expedition) return true
    if (editIDAdresseFacturation !== o.IDadresseFact) return true
    if (editIDAdresseLivraison !== o.IDadresseLiv) return true
    if (linesDirty) return true
    return false
  }, [isEditing, editDateCommande, editRefClient, editCommentaire, editCommentaireInterne, editIDModePaiement, editIDEcheance, editRemise, editFraisPort, editDonation, editExpedition, editIDAdresseFacturation, editIDAdresseLivraison, linesDirty])

  const saveHeaderMut = useMutation({
    mutationFn: () => apiFetch(`/commandes-client/${selectedId}`, {
      method: 'PUT',
      body: JSON.stringify({
        date_commande: inputDateToHfsql(editDateCommande),
        ref_client: editRefClient,
        commentaire: editCommentaire,
        commentaire_interne: editCommentaireInterne,
        IDmode_paiement: editIDModePaiement || 0,
        IDecheance: editIDEcheance || 0,
        remise: Number(editRemise) || 0,
        frais_port: Number(editFraisPort) || 0,
        // Permission-gated field — omit entirely when the user can't set it.
        ...(canMarkDonation ? { donation: editDonation ? 1 : 0 } : {}),
        expedition_groupee: editExpedition.groupee,
        IDadresse_facturation: editIDAdresseFacturation || 0,
        IDadresse_livraison: editIDAdresseLivraison || 0,
      }),
    }),
    onSuccess: () => { invalidateAll(); setIsEditing(false) },
  })

  const deleteMut = useMutation({
    mutationFn: (id: number) => apiFetch(`/commandes-client/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, deletedId) => {
      const cached = queryClient.getQueryData<CommandeListRow[]>(['commandes-client', statusFilter, debouncedQuery]) ?? []
      const remaining = cached.filter((c) => c.IDcommande_client !== deletedId)
      queryClient.invalidateQueries({ queryKey: ['commandes-client'] })
      setIsEditing(false)
      setDeleteCommandeConfirmOpen(false)
      setSelectedId(remaining.length > 0 ? remaining[0].IDcommande_client : null)
    },
  })

  useEffect(() => {
    if (autoEditForId !== null && detail?.IDcommande_client === autoEditForId) {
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

  // « Clôturer » is refused while pieces in stock are still reserved to the order (#1433): the API's
  // 409 carries them, the dialog shows them and sends them back to release them with the closing.
  const [clotureRefus, setClotureRefus] = useState<RefusCloture | null>(null)
  const [clotureErreur, setClotureErreur] = useState<string | null>(null)
  const toggleEtatMut = useMutation({
    mutationFn: (p: { etat: number; liberer?: { fini: number[]; ecru: number[] } }) => apiFetch(`/commandes-client/${selectedId}/etat`, {
      method: 'PUT',
      body: JSON.stringify({ est_soldee: p.etat, ...(p.liberer ? { liberer: p.liberer } : {}) }),
    }),
    onSuccess: (_data, p) => {
      setClotureRefus(null)
      setClotureErreur(null)
      invalidateAll()
      // Released pieces are free stock again, on every stock screen.
      if (p.liberer) invalidateStockCaches(queryClient)
    },
    onError: (e: unknown, p) => {
      const corps = (e as { body?: unknown })?.body
      if (estRefusCloture(corps)) { setClotureRefus(corps); setClotureErreur(null); return }
      if (p.liberer) setClotureErreur((corps as { message?: string } | undefined)?.message ?? 'La clôture a échoué.')
    },
  })

  const handleSelect = useCallback((id: number) => {
    guard.guardAction(() => { setIsEditing(false); setSelectedId(id) })
  }, [guard])

  const handleStatusFilterChange = useCallback((s: 'all' | 'open' | 'terminee') => {
    guard.guardAction(() => { setIsEditing(false); setStatusFilter(s); setSelectedId(null) })
  }, [guard])

  const rows = commandes ?? []

  // Counter pills (mps_designer §41): rouge = something to do now, ambre = very soon, counted over
  // the loaded list. Each toggle narrows the list to its cards; a toggle disarms implicitly when its
  // bucket empties (the pill is hidden at 0, so an armed empty filter would strand the user).
  const urgenceCounts = { rouge: 0, ambre: 0 }
  for (const r of rows) if (r.urgence) urgenceCounts[r.urgence.niveau] += 1
  const urgenceActive: Record<NiveauUrgence, boolean> = {
    rouge: urgenceOn.rouge && urgenceCounts.rouge > 0,
    ambre: urgenceOn.ambre && urgenceCounts.ambre > 0,
  }
  const urgenceRows = urgenceActive.rouge || urgenceActive.ambre
    ? rows.filter((r) => r.urgence && urgenceActive[r.urgence.niveau])
    : rows
  // Status tags, counted over the status filter's list WITHOUT the free text: the text typed to find
  // a tag (« exp ») also narrows the list server-side, which would leave no tag to offer. Same query
  // key as the unsearched list, so it is the cached first load. An active tag stays drawn in the bar
  // even when no loaded order carries it, so the list never empties without a visible cause.
  const { data: commandesSansTexte } = useQuery<CommandeListRow[]>({
    queryKey: ['commandes-client', statusFilter, ''],
    queryFn: () => apiFetch(`/commandes-client?status=${statusFilter}&q=&limit=200`),
  })
  const tags = useMemo(() => commandeTags(commandesSansTexte ?? []), [commandesSansTexte])
  const filteredRows = filterRowsByTags(urgenceRows, activeTags, tags)
  // The order being worked on stays in the list when a gesture takes it out of the active filter
  // (« Réserver tout le fil » turns an amber order neutral: it vanished and the selection jumped
  // to the next card). Kept until another card is picked or the filter changes.
  const filtreCle = JSON.stringify([statusFilter, debouncedQuery, urgenceActive, activeTags])
  const [garde, setGarde] = useState<{ id: number; cle: string } | null>(null)
  useEffect(() => {
    if (selectedId !== null && filteredRows.some((r) => r.IDcommande_client === selectedId)) {
      if (garde?.id !== selectedId || garde.cle !== filtreCle) setGarde({ id: selectedId, cle: filtreCle })
    }
  }, [selectedId, filteredRows, filtreCle, garde])
  const gardeId = garde && garde.cle === filtreCle && garde.id === selectedId ? garde.id : null
  const visibleRows = gardeId !== null && !filteredRows.some((r) => r.IDcommande_client === gardeId)
    ? rows.filter((r) => r.IDcommande_client === gardeId || filteredRows.includes(r))
    : filteredRows

  // A deep-linked order must also show selected in the LEFT list, not only in the detail:
  // scroll its card to the top of the list once the list holds it. Absent from the open list (soldée
  // since), retry once on « Toutes », the latest 200 (same rule as Sous-traitants).
  const deepLinkRef = useRef<number | null>(linkedCommandeId)
  const deepLinkRetriedRef = useRef(false)
  useEffect(() => {
    const id = deepLinkRef.current
    if (id === null || !commandes || isFetching) return
    if (visibleRows.some((r) => r.IDcommande_client === id)) {
      deepLinkRef.current = null
      requestAnimationFrame(() => document.querySelector(`[data-commande-client="${id}"]`)?.scrollIntoView({ block: 'start' }))
      return
    }
    if (deepLinkRetriedRef.current || statusFilter === 'all') { deepLinkRef.current = null; return }
    deepLinkRetriedRef.current = true
    setStatusFilter('all')
    setSelectedId(id) // useAutoSelectFirst fell back to the first open row meanwhile
  }, [commandes, isFetching, visibleRows, statusFilter])

  // Keep the selection valid against the (server-filtered) list. Skip while the
  // list is refetching: after creating a commande we setSelectedId(newId) before
  // the refetch settles, so the stale list wouldn't yet contain it — resetting
  // here would clobber the new selection (and break the auto-enter-edit flow).
  useAutoSelectFirst({
    rows: visibleRows,
    selectedId,
    getId: (c) => c.IDcommande_client,
    select: setSelectedId,
    suspended: isEditing || isFetching,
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
            statusFilter={statusFilter}
            onStatusFilterChange={handleStatusFilterChange}
            tags={tags}
            activeTags={activeTags}
            onActiveTagsChange={(keys) => setActiveTags(keys.slice(-1))}
            urgenceCounts={urgenceCounts}
            urgenceOn={urgenceActive}
            onToggleUrgence={(n) => setUrgenceOn((v) => ({ ...v, [n]: !v[n] }))}
            onNew={() => setCreateOpen(true)}
            canCreate={canEditCommandes}
            isEditing={isEditing}
          />
        }
        detailHeader={
          <DetailHeader
            commande={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            isEditing={isEditing}
            canEdit={canEditCommandes}
            canProforma={canProforma}
            onStartEdit={startEdit}
            onCancelEdit={cancelEdit}
            onSave={() => saveHeaderMut.mutate()}
            isSaving={saveHeaderMut.isPending}
            onDelete={() => setDeleteCommandeConfirmOpen(true)}
            onPrintDoc={(doc) => {
              if (selectedId === null) return
              window.open(`${API_URL}/commandes-client/${selectedId}${DOC_PATH[doc]}/pdf`, '_blank')
            }}
            onEmailDoc={setEmailDoc}
            onOpenExpeditionGroupee={() => setExpGroupeeOpen(true)}
          />
        }
        detail={
          <DetailMain
            commande={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            hasSelection={selectedId !== null}
            isEditing={isEditing}
            editDonation={editDonation}
            onMutationSuccess={invalidateAll}
            onLinesDirtyChange={setLinesDirty}
            affectationLineId={affectationLineId}
            onOpenAffectation={setAffectationLineId}
          />
        }
        sidebar={selectedId !== null ? (
          <DetailSidebar
            commande={detail ?? null}
            isLoading={detailLoading}
            isEditing={isEditing}
            editDateCommande={editDateCommande} onEditDateCommandeChange={setEditDateCommande}
            editRefClient={editRefClient} onEditRefClientChange={setEditRefClient}
            editCommentaire={editCommentaire} onEditCommentaireChange={setEditCommentaire}
            editCommentaireInterne={editCommentaireInterne} onEditCommentaireInterneChange={setEditCommentaireInterne}
            editIDModePaiement={editIDModePaiement} onEditIDModePaiementChange={setEditIDModePaiement}
            editIDEcheance={editIDEcheance} onEditIDEcheanceChange={setEditIDEcheance}
            editRemise={editRemise} onEditRemiseChange={setEditRemise}
            editFraisPort={editFraisPort} onEditFraisPortChange={setEditFraisPort}
            editDonation={editDonation} onEditDonationChange={setEditDonation}
            editExpedition={editExpedition} onEditExpeditionChange={setEditExpedition}
            editIDAdresseFacturation={editIDAdresseFacturation} onEditIDAdresseFacturationChange={setEditIDAdresseFacturation}
            editIDAdresseLivraison={editIDAdresseLivraison} onEditIDAdresseLivraisonChange={setEditIDAdresseLivraison}
            onToggleEtat={() => toggleEtatMut.mutate({ etat: detail?.est_soldee === 1 ? 0 : 1 })}
            isTogglingEtat={toggleEtatMut.isPending}
          />
        ) : null}
        sidebarTitle="Informations"
        hasSelection={selectedId !== null}
        onBack={() => guard.guardAction(() => { setIsEditing(false); setSelectedId(null) })}
      />

      <UnsavedChangesDialog open={guard.showDialog} onAction={guard.handleAction} isSaving={guard.isSaving} />

      <CreateCommandeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(newId) => {
          setCreateOpen(false)
          queryClient.invalidateQueries({ queryKey: ['commandes-client'] })
          setSelectedId(newId)
          setAutoEditForId(newId)
        }}
      />

      {detail && (
        <ExpeditionGroupeeDialog
          open={expGroupeeOpen}
          commande={detail}
          onClose={() => setExpGroupeeOpen(false)}
          onMutationSuccess={invalidateAll}
        />
      )}

      <ClotureRefuseeDialog
        refus={clotureRefus}
        numero={detail?.numero}
        client={detail?.client_nom}
        isPending={toggleEtatMut.isPending}
        error={clotureErreur}
        onCancel={() => { setClotureRefus(null); setClotureErreur(null) }}
        onConfirm={() => { if (clotureRefus) toggleEtatMut.mutate({ etat: 1, liberer: piecesALiberer(clotureRefus) }) }}
      />

      <ConfirmDialog
        open={deleteCommandeConfirmOpen}
        title="Supprimer la commande"
        description="Cette action supprimera la commande, ses lignes et libérera le stock affecté. Elle est irréversible."
        confirmLabel="Supprimer"
        isPending={deleteMut.isPending}
        onCancel={() => setDeleteCommandeConfirmOpen(false)}
        onConfirm={() => { if (selectedId !== null) deleteMut.mutate(selectedId) }}
      />

      {selectedId !== null && (
        <SendEmailDialog
          open={emailDoc !== null}
          onClose={() => setEmailDoc(null)}
          contextLabel={detail?.client_nom ?? undefined}
          queryKey={['commande-client-email-defaults', selectedId, emailDoc ?? 'confirmation']}
          loadDefaults={() => apiFetch(`/commandes-client/${selectedId}${DOC_PATH[emailDoc ?? 'confirmation']}/email-defaults`)}
          pdfUrl={`${API_URL}/commandes-client/${selectedId}${DOC_PATH[emailDoc ?? 'confirmation']}/pdf`}
          pdfAttachmentLabel={emailDoc === 'proforma'
            // 1_000_000 offset mirrors PROFORMA_NUMERO_OFFSET in the API —
            // the proforma numero that can't collide with facturation's.
            ? `proforma-${detail?.numero ? 1_000_000 + Number(detail.numero) : selectedId}.pdf`
            : emailDoc === 'donation-valeur'
              ? `calcul-valeur-donation-${detail?.numero ?? selectedId}.pdf`
              : `confirmation-commande-${selectedId}.pdf`}
          // CGV ride along on the confirmation only — the proforma and the
          // donation valuation are standalone documents.
          extraServerAttachments={emailDoc === 'confirmation' ? [
            { id: 'cgv', label: 'CGV - ETS Malterre.pdf', url: `${API_URL}/commandes-client/cgv/pdf` },
          ] : undefined}
          onSend={async (p) => {
            await postEmail(`${API_URL}/commandes-client/${selectedId}${DOC_PATH[emailDoc ?? 'confirmation']}/email`, p, { includeAttachPdf: true })
            // Both sends log an envoi_email row server-side — refresh the
            // historique tab without a manual reload.
            queryClient.invalidateQueries({ queryKey: ['commande-client-historique', selectedId] })
          }}
        />
      )}
    </>
  )
}

// ── Left Panel: List ───────────────────────────────────

// Urgence colours (mps_designer §41, raw palette): rouge = to do now, ambre = to do very soon.
const URGENCE_CARD: Record<NiveauUrgence, { lisere: string; selected: string; hover: string; text: string }> = {
  rouge: {
    lisere: 'shadow-[inset_4px_0_0_0_rgb(239_68_68)]',
    selected: 'border-red-500 ring-1 ring-red-500',
    hover: 'border-border hover:border-red-500/50',
    text: 'text-red-600',
  },
  ambre: {
    lisere: 'shadow-[inset_4px_0_0_0_rgb(245_158_11)]',
    selected: 'border-amber-500 ring-1 ring-amber-500',
    hover: 'border-border hover:border-amber-500/50',
    text: 'text-amber-700',
  },
}

// ── Search-bar tags ────────────────────────────────────
// One tag per line status present: an order carries it when at least one of its lines has it.
// « À faire » / « Bientôt » are not tags: the counter pills right of the bar already filter on them.

const ETAT_TAG_ORDER = ORDRE_ETATS_LIGNE

function commandeTags(rows: CommandeListRow[]): SearchTagDef<CommandeListRow>[] {
  // « En préparation » is an ORDER state (doctrine des délais §5 ter), first: the orders to prepare.
  const enPreparation = (r: CommandeListRow) => !!r.en_preparation
  const preparation: SearchTagDef<CommandeListRow> = {
    key: 'etat:preparation',
    label: 'En préparation',
    renderPill: (trailing) => <PreparationPill>{trailing}</PreparationPill>,
    count: rows.filter(enPreparation).length,
    predicate: enPreparation,
  }
  return [preparation, ...ETAT_TAG_ORDER.map((etat): SearchTagDef<CommandeListRow> => {
    const predicate = (r: CommandeListRow) => (r.etats_lignes ?? []).includes(etat)
    return {
      key: `etat:${etat}`,
      label: STATUT_LIGNE_META[etat].label,
      renderPill: (trailing) => <EtatLigneTag etat={etat}>{trailing}</EtatLigneTag>,
      count: rows.filter(predicate).length,
      predicate,
    }
  })]
}

const URGENCE_PILLS: Array<{ niveau: NiveauUrgence; title: string; on: string; off: string }> = [
  {
    niveau: 'rouge',
    title: 'Commandes avec quelque chose à faire maintenant',
    on: 'bg-red-500 text-white border-red-500 shadow-sm',
    off: 'bg-red-500/10 text-red-700 border-red-500/30 hover:bg-red-500/20',
  },
  {
    niveau: 'ambre',
    title: 'Commandes avec quelque chose à faire bientôt',
    on: 'bg-amber-500 text-white border-amber-500 shadow-sm',
    off: 'bg-amber-500/10 text-amber-800 border-amber-500/30 hover:bg-amber-500/20',
  },
]

function CommandeList({
  rows, isLoading, isError, error,
  selectedId, onSelect,
  searchQuery, onSearchChange,
  statusFilter, onStatusFilterChange,
  tags, activeTags, onActiveTagsChange,
  urgenceCounts, urgenceOn, onToggleUrgence,
  onNew, canCreate, isEditing,
}: {
  rows: CommandeListRow[]
  isLoading: boolean
  isError: boolean
  error: Error | null
  selectedId: number | null
  onSelect: (id: number) => void
  searchQuery: string
  onSearchChange: (q: string) => void
  statusFilter: 'all' | 'open' | 'terminee'
  onStatusFilterChange: (s: 'all' | 'open' | 'terminee') => void
  tags: SearchTagDef<CommandeListRow>[]
  activeTags: string[]
  onActiveTagsChange: (keys: string[]) => void
  /** Loaded commandes per urgence level: the red and amber counter pills right
   *  of the search input (mps_designer §41). 0 hides a pill. */
  urgenceCounts: Record<NiveauUrgence, number>
  urgenceOn: Record<NiveauUrgence, boolean>
  onToggleUrgence: (n: NiveauUrgence) => void
  onNew: () => void
  canCreate: boolean
  isEditing: boolean
}) {
  return (
    <div className="flex flex-col h-full rounded-lg border shadow-sm bg-zinc-100/80">
      <div className="p-3 border-b rounded-t-lg bg-zinc-200/50 space-y-2">
        <div className="flex items-center gap-2">
          <SmartSearchInput<never, CommandeListRow>
            className="flex-1 min-w-0"
            value={searchQuery}
            onValueChange={onSearchChange}
            tags={tags}
            activeTags={activeTags}
            onActiveTagsChange={onActiveTagsChange}
            placeholder="Rechercher (n°, client, réf...)"
            chipPlaceholder="Rechercher…"
          />
          {/* Counter pills: à faire (rouge), bientôt (ambre). Number-only toggles
              flush right of the search input, hidden when the bucket is
              empty (mps_designer §41). */}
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
            { key: 'open', label: 'En cours' },
            { key: 'terminee', label: 'Soldées' },
            { key: 'all', label: 'Toutes' },
          ] as const).map((opt) => (
            <button
              key={opt.key}
              onClick={() => onStatusFilterChange(opt.key)}
              className={cn(
                'flex-1 px-2 py-1 text-xs rounded-md transition-colors',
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
          const isSelected = selectedId === row.IDcommande_client
          // Neutral by default (mps_designer §41): the liseré says there is something
          // to do on our side, rouge now, ambre very soon (line status × délai).
          const u = row.urgence ? URGENCE_CARD[row.urgence.niveau] : null
          return (
            <div
              key={row.IDcommande_client}
              data-commande-client={row.IDcommande_client}
              onClick={() => onSelect(row.IDcommande_client)}
              className={cn(
                'p-3 border rounded-lg cursor-pointer transition-all bg-white scroll-mt-[9px]',
                isSelected
                  ? (u?.selected ?? 'border-zinc-400 ring-1 ring-zinc-400')
                  : (u?.hover ?? 'border-border hover:border-zinc-400/60'),
                u?.lisere,
              )}
            >
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="font-medium text-sm">N° {row.numero ?? row.IDcommande_client}</span>
                {row.en_preparation
                  ? <PreparationPill className="ml-auto" />
                  : row.avancement && <AvancementPill etat={row.avancement} className="ml-auto" />}
              </div>
              <p className="text-xs text-muted-foreground mt-1 truncate">{row.client_nom || '—'}</p>
              {row.urgence && u && (
                <p className={cn('text-[11px] font-medium mt-1 truncate', u.text)} title={row.urgence.raison}>
                  {row.urgence.raison}
                </p>
              )}
              {/* Only what departs from the default (each line on its own). */}
              {!!row.expedition_groupee && (() => {
                const phrase = phraseEnsemble(row.depart_commande ?? null)
                return (
                  <p className="flex items-center gap-1 text-[11px] text-muted-foreground mt-1 truncate" title={phrase}>
                    <Truck className="h-3 w-3 flex-shrink-0" />{phrase}
                  </p>
                )
              })()}
              <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground">
                {row.date_commande && <span>{formatHfsqlDate(row.date_commande)}</span>}
                <span className="ml-auto text-muted-foreground/70">{row.nb_lignes} ligne{row.nb_lignes > 1 ? 's' : ''}</span>
                {row.total_eur > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-accent/10 font-medium text-foreground tabular-nums">
                    {fmtNum(row.total_eur)} €
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <div className="p-3 border-t text-xs text-muted-foreground flex items-center justify-between rounded-b-lg bg-zinc-200/50">
        <span>{rows.length} commande{rows.length !== 1 ? 's' : ''}</span>
        {!isEditing && canCreate && (
          <Button size="sm" variant="ghost" onClick={onNew} className="text-accent hover:text-accent hover:bg-accent/10">
            <Plus className="h-3.5 w-3.5 mr-1" />Nouvelle
          </Button>
        )}
      </div>
    </div>
  )
}

// ── Center: Detail Header ──────────────────────────────

/** Icon button opening a small popover menu — the print/email header buttons
 *  use it to pick which document (confirmation vs proforma) to act on.
 *  With a single document left (donation order, or no proforma permission) it
 *  drops the menu and fires that document directly — mps_designer §42.3.
 *  Pattern: PrintMenuButton in ClientsExpeditions.tsx. */
function DocMenuButton({ icon: TriggerIcon, title, items, onSelect }: {
  icon: ComponentType<{ className?: string }>
  title: string
  items: Array<{ key: CommandeDocKind; label: string; icon: ComponentType<{ className?: string }> }>
  onSelect: (key: CommandeDocKind) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  // Click outside to close the menu.
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  // Single document → plain direct-action button, no chooser.
  if (items.length === 1) {
    const only = items[0]
    return (
      <Button
        variant="outline" size="icon" className="h-9 w-9"
        title={`${title} : ${only.label}`}
        onClick={() => onSelect(only.key)}
      >
        <TriggerIcon className="h-4 w-4" />
      </Button>
    )
  }

  return (
    <div ref={rootRef} className="relative">
      <Button variant="outline" size="icon" className="h-9 w-9" title={title} onClick={() => setMenuOpen((v) => !v)}>
        <TriggerIcon className="h-4 w-4" />
      </Button>
      {menuOpen && (
        <div className="absolute top-full right-0 mt-1 w-64 rounded-lg border bg-white shadow-lg overflow-hidden z-50">
          {items.map((item) => {
            const ItemIcon = item.icon
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => { onSelect(item.key); setMenuOpen(false) }}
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

function DetailHeader({
  commande, isLoading, isEditing, canEdit, canProforma,
  onStartEdit, onCancelEdit, onSave, isSaving,
  onDelete, onPrintDoc, onEmailDoc, onOpenExpeditionGroupee,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  isEditing: boolean
  canEdit: boolean
  canProforma: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onSave: () => void
  isSaving: boolean
  onDelete: () => void
  onPrintDoc: (doc: CommandeDocKind) => void
  onEmailDoc: (doc: CommandeDocKind) => void
  onOpenExpeditionGroupee: () => void
}) {
  if (!commande && !isLoading) return null
  // Donation orders never produce an invoice — no proforma menu entry. Same
  // for users without the proforma permission: they keep the confirmation
  // only, and DocMenuButton then fires it directly instead of opening a menu.
  const showProforma = canProforma && commande?.donation !== 1
  // Donation orders get the "Calcul de la valeur" of their attached pieces
  // instead — the legacy ETAT_ValeurDonation report.
  const showDonationValeur = commande?.donation === 1
  const docItems: Array<{ key: CommandeDocKind; label: string; icon: ComponentType<{ className?: string }> }> = [
    { key: 'confirmation', label: 'Confirmation de commande', icon: FileCheck2 },
    ...(showProforma ? [{ key: 'proforma' as const, label: 'Facture proforma', icon: ReceiptText }] : []),
    ...(showDonationValeur ? [{ key: 'donation-valeur' as const, label: 'Calcul de la valeur', icon: Calculator }] : []),
  ]
  // Divers lines ship through the expedition_divers ledger, which is organised
  // per carton across the whole order — hence a dedicated grouped-shipment
  // editor, offered only when the order actually carries such a line.
  const hasDiversLines = (commande?.lignes ?? []).some((l) => l.type === 3)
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
                N° {commande?.numero ?? commande?.IDcommande_client}
                <span className="text-muted-foreground font-normal"> · {commande?.client_nom || '—'}</span>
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
                <RappelButton type="commande_client" id={commande.IDcommande_client} titre={`Commande client N° ${commande.numero ?? commande.IDcommande_client}`} />
                {hasDiversLines && (
                  <Button variant="outline" size="icon" className="h-9 w-9" title="Expédition groupée" onClick={onOpenExpeditionGroupee}>
                    <Boxes className="h-4 w-4" />
                  </Button>
                )}
                <DocMenuButton icon={Printer} title="Imprimer" items={docItems} onSelect={onPrintDoc} />
                {/* The confirmation is sent once the order is validated (its dates are then engagements). */}
                <DocMenuButton icon={AtSign} title="Envoyer un email"
                  items={commande?.en_preparation ? docItems.filter((d) => d.key !== 'confirmation') : docItems} onSelect={onEmailDoc} />
                {canEdit && (
                  <Button variant="gold" size="sm" onClick={onStartEdit}>
                    <Pencil className="h-3.5 w-3.5 mr-1.5" />Modifier
                  </Button>
                )}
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
  commande, isLoading, hasSelection, isEditing, editDonation, onMutationSuccess, onLinesDirtyChange, affectationLineId, onOpenAffectation,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  hasSelection: boolean
  isEditing: boolean
  editDonation: boolean
  onMutationSuccess: () => void
  onLinesDirtyChange: (dirty: boolean) => void
  affectationLineId: number | null
  onOpenAffectation: (lineId: number | null) => void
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

  // Donation orders carry stock pieces instead of lignes — the whole center
  // panel swaps to the donation view (mirrors the legacy "Donation" tab).
  // While editing, the layout follows the *draft* toggle so flipping Donation
  // swaps the panel instantly; content mutations (add ligne / add pieces) stay
  // gated until the flag is saved, so cancelling the edit can't leave orphaned
  // lignes on a donation order or donation pieces on a normal one.
  const effectiveDonation = isEditing ? editDonation : commande.donation === 1
  const donationPending = isEditing && editDonation !== (commande.donation === 1)

  if (effectiveDonation) {
    return (
      <DonationSection
        commande={commande}
        isEditing={isEditing}
        pendingSave={donationPending}
        onMutationSuccess={onMutationSuccess}
      />
    )
  }

  const totalEur = commande.lignes.reduce((s, l) => s + (Number(l.montant) || 0), 0)

  return (
    <LignesSection
      commande={commande}
      isEditing={isEditing}
      donationPending={donationPending}
      totalEur={totalEur}
      onMutationSuccess={onMutationSuccess}
      onLinesDirtyChange={onLinesDirtyChange}
      affectationLineId={affectationLineId}
      onOpenAffectation={onOpenAffectation}
    />
  )
}

// ── Center: Lignes Section ─────────────────────────────

const emptyLineForm = {
  type: 2,
  IDreference: 0,
  IDcolori: 0,
  // Divers only — the two ref_divers variation axes (0 = none).
  IDVariation1: 0,
  IDVariation2: 0,
  quantite: '',
  unite: 3,
  prix: '',
  date_livraison: '',
  mode_livraison: 'des_que_prete' as ModeLivraison,
  // Moving a D already given (an engagement): why, and who it is due to.
  report_motif: '',
  report_imputable: '' as '' | 'malterre' | 'client' | 'partenaire',
  commentaire: '',
  // Fini only: the line waits for an étude coloris instead of a coloris (one line = one étude).
  enEtude: false,
  IDetude_col: 0,
}
type LineFormState = typeof emptyLineForm

function LignesSection({
  commande, isEditing, donationPending, totalEur, onMutationSuccess, onLinesDirtyChange, affectationLineId, onOpenAffectation,
}: {
  commande: CommandeDetail
  isEditing: boolean
  /** Donation flag toggled off in the draft but not saved yet — adding lignes is blocked until save. */
  donationPending: boolean
  totalEur: number
  onMutationSuccess: () => void
  onLinesDirtyChange: (dirty: boolean) => void
  affectationLineId: number | null
  onOpenAffectation: (lineId: number | null) => void
}) {
  const [lineDialogOpen, setLineDialogOpen] = useState(false)
  const [editingLine, setEditingLine] = useState<LigneCommande | null>(null)
  const [deleteLineConfirmId, setDeleteLineConfirmId] = useState<number | null>(null)

  const linesLocked = commande.est_soldee === 1

  useEffect(() => {
    if (!isEditing || linesLocked) { setLineDialogOpen(false); setEditingLine(null) }
  }, [isEditing, linesLocked])

  useEffect(() => {
    onLinesDirtyChange(lineDialogOpen)
  }, [lineDialogOpen, onLinesDirtyChange])

  // Côte lines whose price moves after their molleton changed (LIVA #1217) —
  // shown in a dialog, written only on « Mettre à jour ».
  const [cotesARevoir, setCotesARevoir] = useState<CoteARevoir[]>([])
  const checkCotes = useCallback(async (molletons: FiniPair[]) => {
    if (molletons.length === 0) return
    try {
      const rows = await apiFetch<CoteARevoir[]>(
        `/commandes-client/${commande.IDcommande_client}/cotes-a-revoir`
        + `?refs=${molletons.map((m) => m.IDref_fini).join(',')}&coloris=${molletons.map((m) => m.IDcolori).join(',')}`,
      )
      if (rows.length > 0) setCotesARevoir(rows)
    } catch {
      // A failed check never blocks the save that already happened.
    }
  }, [commande.IDcommande_client])

  const deleteLineMut = useMutation({
    mutationFn: (lineId: number) => apiFetch(`/commandes-client/lignes/${lineId}`, { method: 'DELETE' }),
    onSuccess: (_data, lineId) => {
      onMutationSuccess()
      const gone = commande.lignes.find((l) => l.IDligne_commande_client === lineId)
      if (gone && gone.type === 2 && gone.IDreference > 0 && gone.IDcolori > 0) {
        void checkCotes([{ IDref_fini: gone.IDreference, IDcolori: gone.IDcolori }])
      }
    },
  })

  const startAddLine = () => { setEditingLine(null); setLineDialogOpen(true) }
  const startEditLine = (l: LigneCommande) => { setEditingLine(l); setLineDialogOpen(true) }

  const drawerOpen = affectationLineId !== null && !isEditing
  const drawerLigne = drawerOpen
    ? commande.lignes.find((l) => l.IDligne_commande_client === affectationLineId) ?? null
    : null

  // When a line's drawer opens, collapse the list to that line's height and slide it
  // up to the top so the drawer claims all the space below it — identical behaviour for
  // any line. Closing restores the full list and scrolls back to the original top.
  const listScrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = listScrollRef.current
    if (!container) return
    if (affectationLineId !== null && !isEditing) {
      const raf = requestAnimationFrame(() => {
        const el = container.querySelector(`[data-line-id="${affectationLineId}"]`) as HTMLElement | null
        if (!el) return
        const cs = getComputedStyle(container)
        const padTop = parseFloat(cs.paddingTop) || 0
        const padBottom = parseFloat(cs.paddingBottom) || 0
        // Collapse the viewport to one line *instantly* (no height transition) so the
        // scroll target below is measured against the final geometry, not a mid-anim
        // height — otherwise the browser clamps the smooth scroll and the line lands short.
        container.style.maxHeight = `${el.offsetHeight + padTop + padBottom}px`
        // Absolute target = current scroll + how far the line sits below the viewport top.
        const target = container.scrollTop + (el.getBoundingClientRect().top - container.getBoundingClientRect().top) - padTop
        container.scrollTo({ top: target, behavior: 'smooth' })
      })
      return () => cancelAnimationFrame(raf)
    }
    container.style.maxHeight = ''
    container.scrollTo({ top: 0, behavior: 'smooth' })
  }, [affectationLineId, isEditing])

  return (
    <>
      <div className="flex-1 min-h-0 flex flex-col">
        <div ref={listScrollRef} className={cn('overflow-auto space-y-2 p-1 scrollbar-transparent', drawerOpen ? 'flex-shrink-0' : 'flex-1 min-h-0')}>
          {commande.lignes.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
              <Layers className="h-12 w-12 mb-3 opacity-40" />
              <p className="text-sm">Aucune ligne</p>
              {isEditing && !linesLocked && (
                donationPending ? (
                  <p className="text-xs italic mt-3">Enregistrez la commande pour pouvoir ajouter des lignes.</p>
                ) : (
                  <Button variant="outline" size="sm" className="mt-3" onClick={startAddLine}>
                    <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter une ligne
                  </Button>
                )
              )}
            </div>
          ) : (
            commande.lignes.map((l) => (
              <LineCard
                enPreparation={!!commande.en_preparation}
                key={l.IDligne_commande_client}
                line={l}
                isEditing={isEditing}
                linesLocked={linesLocked}
                isDrawerOpen={affectationLineId === l.IDligne_commande_client}
                onEdit={() => startEditLine(l)}
                onDelete={() => setDeleteLineConfirmId(l.IDligne_commande_client)}
                onOpenAffectation={onOpenAffectation}
              />
            ))
          )}

          {isEditing && !linesLocked && !donationPending && commande.lignes.length > 0 && (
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

        {drawerOpen && drawerLigne && (
          <div className="flex-1 min-h-0 flex flex-col mt-3 rounded-lg border border-border/60 overflow-hidden bg-zinc-50/80 animate-in slide-in-from-bottom-4 fade-in-0 duration-200">
            {drawerLigne.type === 3 ? (
              <DiversLineDrawer
                key={drawerLigne.IDligne_commande_client}
                commandeId={commande.IDcommande_client}
                ligne={drawerLigne}
                soldee={Number(commande.est_soldee) === 1}
                onClose={() => onOpenAffectation(null)}
                onSuccess={onMutationSuccess}
              />
            ) : (
              <AffectationDrawer
                key={drawerLigne.IDligne_commande_client}
                commandeId={commande.IDcommande_client}
                ligne={drawerLigne}
                clientNom={commande.client_nom}
                clientId={commande.IDclient}
                soldee={Number(commande.est_soldee) === 1}
                enPreparation={!!commande.en_preparation}
                onClose={() => onOpenAffectation(null)}
                onSuccess={onMutationSuccess}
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
              <span className="text-accent text-base">{fmtNum(totalEur, 2)} €</span>
            </div>
          </div>
        )}
      </div>

      <LineFormDialog
        open={lineDialogOpen}
        commande={commande}
        line={editingLine}
        onClose={() => { setLineDialogOpen(false); setEditingLine(null) }}
        onSuccess={(molletons) => { setLineDialogOpen(false); setEditingLine(null); onMutationSuccess(); void checkCotes(molletons) }}
      />

      <RepriceCotesDialog
        commandeId={commande.IDcommande_client}
        cotes={cotesARevoir}
        onClose={() => setCotesARevoir([])}
        onApplied={() => { setCotesARevoir([]); onMutationSuccess() }}
      />

      <ConfirmDialog
        open={deleteLineConfirmId !== null}
        title="Supprimer la ligne"
        description="Cette ligne sera supprimée et son stock affecté sera libéré."
        confirmLabel="Supprimer"
        isPending={deleteLineMut.isPending}
        onCancel={() => setDeleteLineConfirmId(null)}
        onConfirm={() => {
          if (deleteLineConfirmId !== null) deleteLineMut.mutate(deleteLineConfirmId, { onSuccess: () => setDeleteLineConfirmId(null) })
        }}
      />
    </>
  )
}

// ── Côte reprice prompt (LIVA #1217) ───────────────────
// After a molleton line is added, changed or deleted, the côte lines of the same
// coloris may fall in another band. Nothing is written without asking: a côte
// priced by hand shows up here too, and « Ne pas modifier » keeps every price.

function RepriceCotesDialog({
  commandeId, cotes, onClose, onApplied,
}: {
  commandeId: number
  cotes: CoteARevoir[]
  onClose: () => void
  onApplied: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const applyMut = useMutation({
    mutationFn: () => apiFetch(`/commandes-client/${commandeId}/cotes-a-revoir`, {
      method: 'POST',
      body: JSON.stringify({ lignes: cotes.map((c) => c.IDligne_commande_client) }),
    }),
    onMutate: () => setError(null),
    onSuccess: onApplied,
    onError: (e: Error & { body?: unknown }) => {
      setError((e.body as { message?: string } | undefined)?.message ?? 'Impossible de mettre à jour les prix.')
    },
  })
  const open = cotes.length > 0
  const uniteLabel = (u: number) => (u === 1 ? 'Kg' : u === 3 ? 'Ml' : '')
  const plural = cotes.length > 1

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !applyMut.isPending) onClose() }}>
      <DialogContent className="max-w-lg" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="h-5 w-5 text-accent" />
            {plural ? 'Mettre à jour le prix des côtes' : 'Mettre à jour le prix de la côte'}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            Le molleton a changé : {plural ? 'ces lignes associées changent' : 'cette ligne associée change'} de palier.
          </p>
          <div className="space-y-2">
            {cotes.map((c) => (
              <div key={c.IDligne_commande_client} className={cn('rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3', 'border-l-amber-400/60')}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{c.reference}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {c.coloris} · {fmtNum(c.quantite)} {uniteLabel(c.unite)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 text-sm tabular-nums flex-shrink-0">
                    <span className="text-muted-foreground line-through">{fmtNum(c.prix_actuel, 2)} €</span>
                    <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="font-semibold">{fmtNum(c.prix_nouveau, 2)} €</span>
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground mt-1.5">
                  {c.palier_associe
                    ? `Palier ${c.palier_associe.trancheRolls} rouleaux du molleton ${c.palier_associe.reference}`
                    : 'Palier de sa propre quantité — plus de molleton de ce coloris sur la commande'}
                </p>
              </div>
            ))}
          </div>
          {error && (
            <div className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" /><span>{error}</span>
            </div>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose} disabled={applyMut.isPending}>Ne pas modifier</Button>
          <Button onClick={() => applyMut.mutate()} disabled={applyMut.isPending}>
            {applyMut.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Mettre à jour
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Center: Donation Section ───────────────────────────
// Donation orders (commande_client.donation = 1) have no lignes — instead
// stock pieces (tombé de métier + fini) point at the commande via
// IDcommande_donation. This section lists the attached pieces grouped by
// kind, with the legacy totals footer, and opens the full-stock picker.

const DONATION_COLS: { label: string; width: string; align?: 'right' | 'center' }[] = [
  { label: 'Référence', width: '10%' },
  { label: 'Coloris', width: '14%' },
  { label: 'Numéro', width: '10%' },
  { label: 'Poids', width: '8%', align: 'right' },
  { label: 'Métrage', width: '8%', align: 'right' },
  { label: 'Lot', width: '10%' },
  { label: 'Saisie', width: '9%' },
  { label: '2nd', width: '5%', align: 'center' },
  { label: 'Observations', width: '26%' },
]

/** The 9 shared cells of a donation piece row (section table + picker table). */
function DonationPieceCells({ p }: { p: DonationPiece }) {
  return (
    <>
      <td className="px-2.5 py-1.5 truncate font-medium" title={p.ref_label ?? undefined}>{p.ref_label || '—'}</td>
      <td className="px-2.5 py-1.5 truncate" title={p.coloris_reference ?? undefined}>{p.coloris_reference || '—'}</td>
      <td className="px-2.5 py-1.5 truncate tabular-nums" title={p.numero ?? undefined}>{p.numero || '—'}</td>
      <td className="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap">{p.poids ? `${fmtNum(p.poids, 2)} kg` : '—'}</td>
      <td className="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap">{p.metrage ? `${fmtNum(p.metrage, 2)} ml` : '—'}</td>
      <td className="px-2.5 py-1.5 truncate" title={p.lot ?? undefined}>{p.lot || '—'}</td>
      <td className="px-2.5 py-1.5 tabular-nums text-xs whitespace-nowrap">{p.date_saisie ? formatHfsqlDate(p.date_saisie) : '—'}</td>
      <td className="px-2.5 py-1.5 text-center">
        {!!p.second_choix && <span className="inline-block px-1 rounded bg-amber-400/15 text-amber-700 text-[10px] font-semibold">2nd</span>}
      </td>
      <td className="px-2.5 py-1.5">
        {!!p.observations && <p className="truncate text-xs text-muted-foreground" title={p.observations}>{p.observations}</p>}
        {!!p.defauts && (
          <p className="flex items-center gap-1 text-[11px] text-amber-700" title={p.defauts}>
            <AlertCircle className="h-3 w-3 flex-shrink-0" />
            <span className="truncate">{p.defauts}</span>
          </p>
        )}
        {!p.observations && !p.defauts && <span className="text-muted-foreground">—</span>}
      </td>
    </>
  )
}

function DonationSection({
  commande, isEditing, pendingSave, onMutationSuccess,
}: {
  commande: CommandeDetail
  isEditing: boolean
  /** Donation flag toggled on in the draft but not saved yet — attaching pieces is blocked until save. */
  pendingSave: boolean
  onMutationSuccess: () => void
}) {
  const commandeId = commande.IDcommande_client
  const [pickerOpen, setPickerOpen] = useState(false)
  const locked = commande.est_soldee === 1

  const { data, isLoading } = useQuery<DonationPayload>({
    queryKey: ['commande-client-donation', commandeId],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/donation-pieces`),
  })

  // The picker is an edit-mode affordance — close it when leaving edit mode
  // (or when the commande gets soldée under us).
  useEffect(() => { if (!isEditing || locked) setPickerOpen(false) }, [isEditing, locked])

  const ecru = data?.ecru ?? []
  const fini = data?.fini ?? []
  const nb = ecru.length + fini.length
  const totalPoids = ecru.reduce((s, p) => s + (Number(p.poids) || 0), 0)
    + fini.reduce((s, p) => s + (Number(p.poids) || 0), 0)
  const totalMetrage = fini.reduce((s, p) => s + (Number(p.metrage) || 0), 0)
  const colSpan = DONATION_COLS.length

  return (
    <>
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex-shrink-0 flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Gift className="h-3.5 w-3.5 text-accent" />
            Pièces en donation
          </div>
          {isEditing && !locked && !pendingSave && nb > 0 && (
            <Button variant="outline" size="sm" onClick={() => setPickerOpen(true)}>
              <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter / Modifier
            </Button>
          )}
        </div>

        {isLoading ? (
          <div className="flex-1 flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
        ) : nb === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-12 text-muted-foreground">
            <Gift className="h-12 w-12 mb-3 opacity-40" />
            <p className="text-sm">Aucune pièce en donation</p>
            {isEditing && !locked && (
              pendingSave ? (
                <p className="text-xs italic mt-3">Enregistrez la commande pour pouvoir ajouter des pièces.</p>
              ) : (
                <Button variant="outline" size="sm" className="mt-3" onClick={() => setPickerOpen(true)}>
                  <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter des pièces
                </Button>
              )
            )}
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col rounded-lg border border-border/60 bg-white shadow-sm overflow-hidden">
            <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>
              <colgroup>
                {DONATION_COLS.map((c) => <col key={c.label} style={{ width: c.width }} />)}
              </colgroup>
              <thead className="bg-zinc-200/60 border-b border-border/60">
                <tr className="text-xs uppercase tracking-wide text-muted-foreground">
                  {DONATION_COLS.map((c) => (
                    <th key={c.label} className={cn('px-2.5 py-2 font-semibold whitespace-nowrap', c.align === 'right' ? 'text-right' : c.align === 'center' ? 'text-center' : 'text-left')}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
            </table>
            <div className="flex-1 min-h-0 overflow-auto scrollbar-transparent">
              <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>
                <colgroup>
                  {DONATION_COLS.map((c) => <col key={c.label} style={{ width: c.width }} />)}
                </colgroup>
                <tbody>
                  {ecru.length > 0 && <GroupBandRow label={`Pièces tombé de métier (${ecru.length})`} colSpan={colSpan} />}
                  {ecru.map((p) => (
                    <tr key={`e${p.id}`} className="border-b border-border/40">
                      <DonationPieceCells p={p} />
                    </tr>
                  ))}
                  {fini.length > 0 && <GroupBandRow label={`Pièces fini (${fini.length})`} colSpan={colSpan} />}
                  {fini.map((p) => (
                    <tr key={`f${p.id}`} className="border-b border-border/40">
                      <DonationPieceCells p={p} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {nb > 0 && (
          <div className="flex-shrink-0 mt-3 pt-3 border-t border-border/60 flex items-center justify-between text-sm font-medium">
            <span className="text-muted-foreground text-xs uppercase tracking-wide">
              Total · {nb} pièce{nb > 1 ? 's' : ''}
            </span>
            <div className="flex items-center gap-4 tabular-nums">
              {totalMetrage > 0 && <span className="text-muted-foreground">{fmtNum(totalMetrage, 1)} ml</span>}
              <span className="text-accent text-base">{fmtNum(totalPoids, 1)} kg</span>
            </div>
          </div>
        )}
      </div>

      <DonationPickerDialog
        commandeId={commandeId}
        open={pickerOpen}
        attached={data}
        onClose={() => setPickerOpen(false)}
        onApplied={() => { setPickerOpen(false); onMutationSuccess() }}
      />
    </>
  )
}

// Full-stock picker — mirrors the legacy "Donation de pièces" dialog: a
// Tombé de métier / Fini tab pair over the entire eligible stock, checkboxes
// pre-checked for pieces already attached, Valider applies the new set.
function DonationPickerDialog({
  commandeId, open, attached, onClose, onApplied,
}: {
  commandeId: number
  open: boolean
  attached: DonationPayload | undefined
  onClose: () => void
  onApplied: () => void
}) {
  const queryClient = useQueryClient()
  const [kind, setKind] = useState<'ecru' | 'fini'>('ecru')
  const [search, setSearch] = useState('')
  // null = candidates for that kind not loaded yet — that kind is left untouched.
  const [selEcru, setSelEcru] = useState<Set<number> | null>(null)
  const [selFini, setSelFini] = useState<Set<number> | null>(null)
  const [error, setError] = useState<string | null>(null)

  const ecruQ = useQuery<DonationPiece[]>({
    queryKey: ['commande-client-donation-candidates', commandeId, 'ecru'],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/donation-candidates?kind=ecru`),
    enabled: open,
  })
  const finiQ = useQuery<DonationPiece[]>({
    queryKey: ['commande-client-donation-candidates', commandeId, 'fini'],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/donation-candidates?kind=fini`),
    enabled: open && kind === 'fini',
  })

  // Reset all local state when the dialog closes.
  useEffect(() => {
    if (!open) { setKind('ecru'); setSearch(''); setSelEcru(null); setSelFini(null); setError(null) }
  }, [open])
  // Hydrate each kind's selection once from the attached flags.
  useEffect(() => {
    if (open && ecruQ.data && selEcru === null) setSelEcru(new Set(ecruQ.data.filter((p) => p.attached === 1).map((p) => p.id)))
  }, [open, ecruQ.data, selEcru])
  useEffect(() => {
    if (open && finiQ.data && selFini === null) setSelFini(new Set(finiQ.data.filter((p) => p.attached === 1).map((p) => p.id)))
  }, [open, finiQ.data, selFini])

  const list = kind === 'ecru' ? ecruQ.data : finiQ.data
  const sel = kind === 'ecru' ? selEcru : selFini
  const loading = (kind === 'ecru' ? ecruQ.isLoading : finiQ.isLoading) || sel === null

  const filtered = useMemo(() => {
    const base = list ?? []
    const q = search.trim().toLowerCase()
    if (!q) return base
    return base.filter((p) =>
      [p.ref_label, p.coloris_reference, p.numero, p.lot, p.observations, p.defauts]
        .some((v) => v && v.toLowerCase().includes(q)),
    )
  }, [list, search])

  const toggle = (id: number) => {
    setError(null)
    const setter = kind === 'ecru' ? setSelEcru : setSelFini
    setter((prev) => {
      if (!prev) return prev
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Selection summary — kinds not yet visited fall back to the currently
  // attached pieces (their set is untouched by Valider).
  const ecruSelPieces = selEcru && ecruQ.data ? ecruQ.data.filter((p) => selEcru.has(p.id)) : attached?.ecru ?? []
  const finiSelPieces = selFini && finiQ.data ? finiQ.data.filter((p) => selFini.has(p.id)) : attached?.fini ?? []
  const nbSel = ecruSelPieces.length + finiSelPieces.length
  const selPoids = ecruSelPieces.reduce((s, p) => s + (Number(p.poids) || 0), 0)
    + finiSelPieces.reduce((s, p) => s + (Number(p.poids) || 0), 0)

  const applyMut = useMutation({
    mutationFn: async () => {
      const jobs: Array<{ k: 'ecru' | 'fini'; sel: Set<number>; list: DonationPiece[] }> = []
      if (selEcru && ecruQ.data) jobs.push({ k: 'ecru', sel: selEcru, list: ecruQ.data })
      if (selFini && finiQ.data) jobs.push({ k: 'fini', sel: selFini, list: finiQ.data })
      let last: DonationPayload | null = null
      for (const { k, sel: s, list: l } of jobs) {
        const attachedIds = new Set(l.filter((p) => p.attached === 1).map((p) => p.id))
        const changed = s.size !== attachedIds.size || Array.from(s).some((x) => !attachedIds.has(x))
        if (!changed) continue
        last = await apiFetch(`/commandes-client/${commandeId}/donation-pieces`, {
          method: 'PUT',
          body: JSON.stringify({ kind: k, ids: Array.from(s) }),
        })
      }
      return last
    },
    onSuccess: (payload) => {
      // The PUT returns the refreshed attached payload — hydrate directly
      // (no refetch flicker), and drop the candidates cache so the next open
      // re-reads fresh attached flags.
      if (payload) {
        queryClient.setQueryData(['commande-client-donation', commandeId], { ecru: payload.ecru, fini: payload.fini })
      }
      queryClient.removeQueries({ queryKey: ['commande-client-donation-candidates', commandeId] })
      onApplied()
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Erreur lors de l’enregistrement'),
  })

  const pickerCols = [
    { label: '', width: '4%', align: 'center' as const },
    ...DONATION_COLS.map((c) => (c.label === 'Observations' ? { ...c, width: '22%' } : c)),
  ]

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !applyMut.isPending) onClose() }}>
      <DialogContent className="max-w-6xl w-[92vw] h-[85vh] p-0 border-0 bg-primary overflow-hidden flex flex-col">
        <BandeauDialog icon={Gift} titre="Pièces en donation" sousTitre="Cochez les pièces données avec cette commande"
          disabled={applyMut.isPending} onClose={onClose} />

        <div className="flex-1 min-h-0 bg-zinc-100 p-4 flex flex-col">
        <div className="flex-shrink-0 flex items-center gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-200">
            {([
              { key: 'ecru' as const, label: 'Tombé de métier', Icon: TmRollIcon, count: ecruQ.data?.length },
              { key: 'fini' as const, label: 'Fini', Icon: FiniRollIcon, count: finiQ.data?.length },
            ]).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setKind(t.key)}
                className={cn(
                  'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                  kind === t.key ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
                )}
              >
                <t.Icon className="h-3.5 w-3.5" />
                <span>{t.label}{t.count != null ? ` (${t.count})` : ''}</span>
              </button>
            ))}
          </div>
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Rechercher (référence, coloris, numéro, lot, observations)"
              className="h-9 w-full pl-8 pr-3 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
        </div>

        <div className="mt-3 flex-1 min-h-0 flex flex-col rounded-lg border border-border/60 bg-white shadow-sm overflow-hidden">
          <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>
            <colgroup>
              {pickerCols.map((c, i) => <col key={`${c.label}${i}`} style={{ width: c.width }} />)}
            </colgroup>
            <thead className="bg-zinc-200/60 border-b border-border/60">
              <tr className="text-xs uppercase tracking-wide text-muted-foreground">
                {pickerCols.map((c, i) => (
                  <th key={`${c.label}${i}`} className={cn('px-2.5 py-2 font-semibold whitespace-nowrap', c.align === 'right' ? 'text-right' : c.align === 'center' ? 'text-center' : 'text-left')}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
          </table>
          <div className="flex-1 min-h-0 overflow-auto scrollbar-transparent">
            {loading ? (
              <div className="h-full flex items-center justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-accent" />
              </div>
            ) : filtered.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Package className="h-10 w-10 mb-2 opacity-40" />
                <p className="text-sm">{search.trim() ? 'Aucune pièce ne correspond à la recherche' : 'Aucune pièce disponible en stock'}</p>
              </div>
            ) : (
              <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>
                <colgroup>
                  {pickerCols.map((c, i) => <col key={`${c.label}${i}`} style={{ width: c.width }} />)}
                </colgroup>
                <tbody>
                  {filtered.map((p) => {
                    const checked = sel?.has(p.id) ?? false
                    return (
                      <tr
                        key={p.id}
                        onClick={() => toggle(p.id)}
                        className={cn('border-b border-border/40 cursor-pointer transition-colors', checked ? 'bg-accent/10' : 'hover:bg-accent/5')}
                      >
                        <td className="px-2.5 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggle(p.id)}
                            onClick={(e) => e.stopPropagation()}
                            className="h-4 w-4 rounded border-input text-accent focus:ring-2 focus:ring-ring cursor-pointer"
                          />
                        </td>
                        <DonationPieceCells p={p} />
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
          <div className="flex-shrink-0 border-t border-border/60 bg-zinc-200/50 px-3 py-1.5 text-xs text-muted-foreground flex items-center justify-between tabular-nums">
            <span>Nombre de pièces : {list?.length ?? '—'}</span>
            {search.trim() && <span>{filtered.length} affichée{filtered.length > 1 ? 's' : ''}</span>}
          </div>
        </div>

        </div>

        <div className="flex-shrink-0 rounded-b-lg border-t border-border/60 bg-zinc-200 px-4 py-3 flex items-center gap-2">
          {error ? (
            <p className="text-xs text-destructive mr-auto">{error}</p>
          ) : (
            <p className="text-xs text-muted-foreground mr-auto tabular-nums">
              Sélection : {nbSel} pièce{nbSel > 1 ? 's' : ''} · {fmtNum(selPoids, 1)} kg
            </p>
          )}
          <Button variant="outline" onClick={onClose} disabled={applyMut.isPending}>Annuler</Button>
          <Button onClick={() => applyMut.mutate()} disabled={applyMut.isPending || (selEcru === null && selFini === null)}>
            {applyMut.isPending
              ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              : <CheckCircle2 className="h-4 w-4 mr-1.5" />}
            Valider
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The navy band of a §18.D dialog (mps_designer §43): gold tile, white title, subtitle, close.
 *  Its DialogContent is `p-0 border-0 bg-primary overflow-hidden flex flex-col`, an opaque
 *  bg-zinc-100 body and a bg-zinc-200 rounded-b-lg footer. */
function BandeauDialog({ icon: Icon, titre, sousTitre, disabled, onClose }: {
  icon: ComponentType<{ className?: string }>
  titre: ReactNode
  sousTitre?: ReactNode
  disabled?: boolean
  onClose: () => void
}) {
  return (
    <div className="flex-shrink-0 flex items-center gap-2.5 rounded-t-lg border-b-2 border-gold bg-primary px-4 py-2.5">
      <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
        <Icon className="h-[18px] w-[18px]" />
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">{titre}</h2>
        {sousTitre && <div className="text-xs text-white/70 truncate">{sousTitre}</div>}
      </div>
      <Button variant="ghost" size="icon" title="Fermer" disabled={disabled} onClick={onClose}
        className="h-8 w-8 flex-shrink-0 text-white/80 hover:bg-white/15 hover:text-white">
        <X className="h-4 w-4" />
      </Button>
    </div>
  )
}

// Micro label + value stat block used on line cards — same label/value
// language as the mobile CardKV (uppercase micro label, tabular value).
/** « Commandé » with, on hover, the rolls it represents — one roll sized as on the Fiche tarif
 *  (API lib/rouleaux-estimes.ts). Same tooltip grammar as the roll note icons. */
function CommandeStat({ line }: { line: LigneCommande }) {
  const value = `${fmtNum(line.quantite, 1)} ${line.unite_label}`
  const r = line.rouleaux_estimes
  if (!r) return <LineStat label="Commandé" value={value} />
  const ml = line.unite === 3
  const entier = Math.round(r.nb)
  return (
    <Tooltip
      side="bottom"
      align="start"
      content={
        <div className="w-max min-w-[230px] py-1 font-normal">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Rouleaux estimés</p>
          <p className="mt-0.5 flex items-baseline gap-1.5">
            <span className="text-2xl font-bold tabular-nums text-primary">{entier < 1 ? '< 1' : `≈ ${fmtNum(entier)}`}</span>
            <span className="text-sm text-muted-foreground">rouleau{entier >= 2 ? 'x' : ''}</span>
          </p>
          <div className="mt-2 pt-2 border-t border-border/60 space-y-1 text-xs tabular-nums">
            <RouleauRow label={`1 rouleau d'écru${r.ref_ecru ? ` ${r.ref_ecru}` : ''}`} value={`${fmtNum(r.poids_rouleau, 1)} kg`} />
            {ml && <RouleauRow label="× rendement" value={`${fmtNum(r.rendement || r.taille / r.poids_rouleau, 2)} Ml/kg`} />}
            {ml && <RouleauRow label="= 1 rouleau fini" value={`${fmtNum(r.taille, 1)} Ml`} strong />}
            <RouleauRow
              label={`${fmtNum(line.quantite, 1)} ÷ ${fmtNum(r.taille, 1)} ${line.unite_label}`}
              value={`${fmtNum(r.nb, 1)} rlx`}
              strong
            />
          </div>
        </div>
      }
    >
      <LineStat
        label="Commandé"
        value={value}
        valueClass={SOULIGNE_INFO}
      />
    </Tooltip>
  )
}

function RouleauRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn(strong && 'font-semibold text-foreground')}>{value}</span>
    </div>
  )
}

/** A figure with a hover (Vincent 2026-10-29): dotted underline, the card's own cursor kept (the hand). */
/** « Commande complète »: the order leaves when its last line still to ship is ready, i.e. the latest D
 *  among them (doctrine des délais §5 bis). Null when one of them has no date yet. */
/** Launched on its planned date, the line is ready after D (« planifiée trop tard », API planif_tardive).
 *  Null when in time — or when the launch is planned « en urgence » and that holds D. One rule for the
 *  line card (both dates red) and the drawer's « Planifié le … » button. */
function lancementTropTard(l: LigneCommande): { preteLe: string; delai: string } | null {
  if (l.urgence_prevue?.tient) return null
  return l.date_lancement && l.prete_si_lance_le && l.date_livraison && l.prete_si_lance_le > l.date_livraison
    ? { preteLe: l.prete_si_lance_le, delai: l.date_livraison } : null
}

/** The launch dialog's « Commande urgente » when it opens: on, with the date to ask, when the line's
 *  launch of that step was planned « en urgence » and the urgency is still needed (the API gives none
 *  otherwise); off else. The user may still change or untick it. */
function urgenceDuPlan(l: LigneCommande, etape: EtapeLancement): UrgenceSaisie {
  const u = l.etape_lancement === etape ? l.urgence_prevue : null
  // A date the dyer could not be asked (under its floor) is never proposed: the API would refuse it.
  return u && !u.trop_court ? { active: true, date: hfsqlDateToInput(u.souhaitee) } : URGENCE_VIDE
}

function departCommande(lignes: LigneCommande[]): string | null {
  const restantes = lignes.filter((l) => l.statut?.etat !== 'expediee' && l.statut?.etat !== 'soldee')
  if (restantes.some((l) => !l.date_livraison)) return null
  return restantes.reduce<string | null>((m, l) => (!m || l.date_livraison! > m ? l.date_livraison : m), null)
}

function LineCard({
  line, enPreparation, isEditing, linesLocked, isDrawerOpen, onEdit, onDelete, onOpenAffectation,
}: {
  line: LigneCommande
  /** « En préparation »: a line without a date shows its earliest date, neutral (the validation gives it) */
  enPreparation: boolean
  isEditing: boolean
  linesLocked: boolean
  isDrawerOpen: boolean
  onEdit: () => void
  onDelete: () => void
  onOpenAffectation: (lineId: number | null) => void
}) {
  const { border, iconBg, iconColor } = lineCardColors(line)
  // Domain icon per line type — same visual language as the sidebar nav: écru → TmRollIcon,
  // fini → FiniRollIcon, divers → Box. Large, in its own column: it IS the type (no « Fini » chip
  // since Vincent 2026-10-28), the hover names it.
  const TypeIcon = line.type === 2 ? FiniRollIcon : line.type === 3 ? Box : TmRollIcon
  const typeLabel = line.type === 2 ? 'Fini' : line.type === 3 ? 'Divers' : 'Tombé de métier'
  const canAffect = line.type === 1 || line.type === 2
  // Divers lines carry no rolls, but they DO open a drawer — theirs ships
  // catalog articles through the expedition_divers ledger.
  const isDivers = line.type === 3
  const clickable = !isEditing && (canAffect || isDivers)
  const target = Number(line.quantite) || 0
  const pct = target > 0 ? Math.min(100, (line.affecte / target) * 100) : 0
  // Divers gauge tracks shipped-vs-ordered (there is nothing to reserve).
  const shipPct = target > 0 ? Math.min(100, (line.expedie / target) * 100) : 0
  const variations = [line.variation1_label, line.variation2_label].filter(Boolean).join(' · ')
  // Waiting for its étude coloris: no coloris yet, no délai to give (API lib/etude-ligne-client.ts).
  const enEtude = attendEtude(line)
  // Launched on its planned date, the line is ready after D (« planifiée trop tard », API planif_tardive):
  // both dates are in question, so both are red — unless the launch is planned « en urgence » and that
  // holds D (API lib/lancement-ligne.ts): neutral, the siren says how.
  const urgencePrevue = line.urgence_prevue?.tient ? line.urgence_prevue : null
  const tropTard = lancementTropTard(line)

  return (
    <div
      data-line-id={line.IDligne_commande_client}
      className={cn(
        'group rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3.5',
        border,
        clickable && 'cursor-pointer hover:bg-zinc-100 hover:border-accent/40 transition-colors',
        isDrawerOpen && 'ring-1 ring-accent bg-accent/[0.06] border-accent/50',
      )}
      onClick={clickable ? () => onOpenAffectation(isDrawerOpen ? null : line.IDligne_commande_client) : undefined}
    >
      {/* Top row: icon, reference / coloris, status; the body below starts at the card's left edge,
          under the icon (Vincent 2026-10-28). */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <div title={typeLabel} className={cn('h-10 w-10 rounded-lg flex items-center justify-center flex-shrink-0', iconBg)}>
            <TypeIcon className={cn('h-[22px] w-[22px]', iconColor)} />
          </div>
          <div className="min-w-0">
            {/* The card's title, one step above the figures (16 px): the reference semibold, the rest muted. */}
            <p className="text-base font-semibold truncate">
              {line.ref_label || '—'}
              {line.colori_reference ? <span className="font-normal text-muted-foreground"> - {line.colori_reference}</span> : null}
              {enEtude ? <span className="font-normal text-muted-foreground"> - en étude : {line.etude?.libelle || '—'}</span> : null}
              {variations ? <span className="font-normal text-muted-foreground"> · {variations}</span> : null}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {/* The launch date beside the pill (« Planifiée » before it, « À lancer » red from it). */}
          {canAffect && !linesLocked && (line.statut?.etat === 'planifiee' || line.statut?.etat === 'a_lancer') && (
            <LancementLabel date={line.date_lancement} etape={line.etape_lancement} rouge={line.statut?.etat === 'a_lancer' && line.urgence === 'rouge'}
              tropTard={tropTard} urgence={urgencePrevue} />
          )}
          {/* Planned « en urgence » without a launch date (LIVA #1396): the dyeing that follows the
              knitting in progress — and still on the line once the écru is knitted, until its order. */}
          {canAffect && !linesLocked && !line.date_lancement && urgencePrevue && (line.statut?.etat === 'tricotage' || line.statut?.etat === 'a_lancer') && (
            <UrgencePrevueLabel urgence={urgencePrevue} etape={line.etape_lancement} />
          )}
          {/* A divers line has nothing to launch (#1362): « À lancer » there only meant « not shipped yet ».
              Short of stock it reads « Attente stock ». */}
          {line.statut && !(line.type === 3 && line.statut.etat === 'a_lancer') && <StatutLignePill statut={line.statut} />}
          {isEditing && !linesLocked && (
            <div className="flex gap-0.5">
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
      {/* Stat row — mirrors the PDF lines-table vocabulary (Commandé ·
          Expédié · Prix u. · Montant), expedition date pinned right with
          its urgency color. Single source for the ordered quantity. */}
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-1.5">
        <CommandeStat line={line} />
        {(canAffect || isDivers) && (
          <LineStat
            label="Expédié"
            value={`${fmtNum(line.expedie, 1)} ${line.unite_label}`}
            valueClass={target > 0 && line.expedie >= target - 0.001 ? 'text-green-600' : undefined}
          />
        )}
        {line.prix > 0 && <LineStat label="Prix u." value={`${fmtNum(line.prix, 2)} €`} />}
        {line.montant > 0 && <LineStat label="Montant" value={`${fmtNum(line.montant, 2)} €`} />}
        {(() => {
          // The tint follows the line's verdict (API urgenceLigne) and sits on D, the one date it is about.
          const tint = line.urgence === 'rouge' ? 'text-red-600' : line.urgence === 'ambre' ? 'text-amber-600' : undefined
          const etat = line.statut?.etat
          const retard = line.delai_initial && line.date_livraison && line.delai_initial !== line.date_livraison
            ? joursEntre(line.delai_initial, line.date_livraison) : 0
          // A line with a launch date (doctrine des délais §5, label beside the pill): its colour is
          // about that date, not the délai — unless that launch date makes D impossible to hold.
          const parLancement = canAffect && (etat === 'a_lancer' || etat === 'planifiee') && !!line.date_lancement && !!line.date_livraison && !tropTard
          return (
            <div className="ml-auto flex items-end gap-4 text-right">
              {enEtude && !line.date_livraison && (
                <LineStat label="Date" value="Après l’étude" valueClass="text-muted-foreground font-medium" title="Pas de délai tant que le client n’a pas validé le coloris" />
              )}
              {/* ONE date per line, always « Prête le » (doctrine des délais §5 bis): how it then leaves is the
                  order's, in the hover. Without a date: its earliest date (doctrine §5 ter), neutral while the
                  order is in préparation (the validation gives it), red once validated (ours to get). */}
              {!(enEtude && !line.date_livraison) && (() => {
                // Shipped or closed: nothing to obtain any more.
                const partie = etat === 'expediee' || etat === 'soldee'
                const plusTot = line.au_plus_tot
                if (!line.date_livraison && !partie && plusTot) {
                  return (
                    <Tooltip side="top" content={<DelaiLigneDetail auPlusTot={plusTot} />}>
                      <LineStat
                        label="Prête au plus tôt le"
                        value={formatHfsqlDate(plusTot.date)}
                        valueClass={cn(SOULIGNE_INFO, !enPreparation && 'text-red-600')}
                      />
                    </Tooltip>
                  )
                }
                const stat = (
                  <LineStat
                    label={`Prête le${retard > 0 ? ` · +${retard} j` : ''}`}
                    // A divers line has no earliest date: its date is ours to choose (#1362), not to obtain.
                    value={line.date_livraison ? formatHfsqlDate(line.date_livraison) : partie ? '—' : line.type === 3 ? 'Date à choisir' : 'À obtenir'}
                    title={!line.date_livraison && !partie && line.type === 3 ? 'Modifier la ligne pour choisir sa date « Prête le »' : undefined}
                    valueClass={!line.date_livraison ? (partie ? 'text-muted-foreground' : 'text-red-600') : cn(SOULIGNE_INFO, !(parLancement || enPreparation || !!line.relance_appel_le) && tint)}
                  />
                )
                if (!line.date_livraison) return stat
                return (
                  <>
                  <Tooltip side="top" content={
                    // Held by a launch date to come: the timeline runs from that date (Vincent 2026-11-23).
                    <DelaiLigneDetail auPlusTot={partie ? null : (line.au_plus_tot_planifie ?? line.au_plus_tot)}
                      // « Lancée aujourd'hui » is the first gesture of a date planned too late, nothing else.
                      lanceeAujourdhui={!partie && tropTard && line.au_plus_tot_planifie ? line.au_plus_tot?.date : null}
                      entete={{
                        date: line.date_livraison,
                        lignes: [
                          line.delai_initial && retard !== 0 ? `Engagement ${formatHfsqlDate(line.delai_initial)}` : enPreparation ? 'Date libre jusqu’à la validation' : 'Notre engagement',
                        ],
                        alerte: tropTard && tint === 'text-red-600' && !partie ? `${GESTES_TROP_TARD}.` : undefined,
                      }} />
                  }>{stat}</Tooltip>
                  {/* How the line leaves once ready (LIVA #1354), right of its date. */}
                  {!partie && (() => {
                    const d = DEPARTS_LIGNE.find((x) => x.mode === line.mode_livraison) ?? DEPARTS_LIGNE[0]
                    return <LineStat label="Départ" value={d.court} title={d.aide} />
                  })()}
                  {/* Ready and waiting for the client's call: the day we chase him (API relanceAppelLe), the
                      day the line turns red. The colour is about THAT date, so it sits here, not on D. */}
                  {!partie && !!line.relance_appel_le && (
                    <LineStat
                      label="Relance le"
                      value={formatHfsqlDate(line.relance_appel_le)}
                      valueClass={!enPreparation ? tint : undefined}
                      title="Le jour où relancer le client s’il n’a pas appelé (délai « Relance sur appel » de sa fiche, compté après « Prête le »)"
                    />
                  )}
                  </>
                )
              })()}
            </div>
          )
        })()}
      </div>
      {enEtude && <EtudeLigneBandeau line={line} />}
      {/* An urgency asked of the partner this line waits for (API lib/urgence-sst.ts): asked and chased
          on the partner's order. While its answer is awaited the card says nothing (Vincent 2026-11-24:
          the date's hover carries it, the step ends on the date wished); overdue, the line is red and
          this is the action it prints. */}
      {(() => {
        const etape = line.statut?.etat === 'expediee' || line.statut?.etat === 'soldee' ? null : line.au_plus_tot?.etapes.find((e) => e.urgence)
        const u = etape?.urgence
        if (!u || !u.aRelancer || line.urgence !== 'rouge') return null
        const qui = etape?.partenaire ? ` à ${etape.partenaire}` : ''
        return (
          <div className="flex items-center gap-1.5 mt-2 text-[11px]">
            <UrgenceIcon />
            <span className="truncate text-red-600 font-medium">
              Urgence demandée{qui} le {formatHfsqlDate(u.demandeeLe).slice(0, 5)}
              {u.dateSouhaitee ? ` pour le ${formatHfsqlDate(u.dateSouhaitee).slice(0, 5)}` : ''}
              {` · sans réponse depuis le ${formatHfsqlDate(u.reponseAttendue).slice(0, 5)} : relancer sur la commande ${etape?.libelle === 'Ennoblissement' ? 'd’ennoblissement' : etape?.libelle === 'Fil' ? 'de fil' : 'de tricotage'}`}
            </span>
          </div>
        )
      })()}
      {!!line.commentaire?.trim() && (
        <div className="flex items-start gap-1.5 mt-2">
          <MessageSquare className="h-3 w-3 text-muted-foreground/50 flex-shrink-0 mt-0.5" />
          <p className="text-[11px] text-muted-foreground italic">{line.commentaire.trim()}</p>
        </div>
      )}
      {/* Matter gauge for écru/fini lines: one stage per colour (shipped → ready → at the dyer →
          being knitted → yarn reserved), full green when every kilo of the line is in the circuit. */}
      {canAffect && <LigneMatiereGauge line={line} target={target} />}
      {/* Divers lines have nothing to reserve — the gauge tracks what shipped. */}
      {isDivers && (
        <div className="mt-2 flex items-center gap-2">
          <div className="h-1.5 flex-1 rounded-full bg-zinc-200 overflow-hidden">
            <div
              className={cn('h-full rounded-full transition-all', shipPct >= 99.9 ? 'bg-green-500' : 'bg-accent')}
              style={{ width: `${shipPct}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums flex-shrink-0">
            Expédié {fmtNum(line.expedie, 1)} / {fmtNum(line.quantite, 1)} {line.unite_label}
          </span>
        </div>
      )}
    </div>
  )
}

/** A fini line waiting for its étude coloris: who holds the étude and when we chase. The relance is the
 *  ÉTUDE's gesture, never the line's (Vincent 2026-11-27): it leaves from the « @ » button of Finis ›
 *  Études coloris, so the banner names it and leads there. Red only when the relance is due or the étude
 *  no longer leads to a coloris: then it is ours to act (mps_designer §41). */
function EtudeLigneBandeau({ line }: { line: LigneCommande }) {
  const e = line.etude
  const attente = e?.attente ?? 'annulee'
  const due = attente === 'annulee' || attente === 'acceptee' || line.urgence === 'rouge'
  const qui = attente === 'type' ? 'le type du client' : attente === 'labo' ? 'l’ennoblisseur' : 'le client'
  const texte = attente === 'annulee'
    ? 'Étude annulée : choisir un coloris ou annuler la ligne'
    : attente === 'acceptee'
      ? 'Coloris accepté : à choisir sur la ligne'
      : `Attend ${qui}${e?.depuis ? ` depuis le ${formatHfsqlDate(e.depuis)}` : ''}`
        + (e?.relance_le ? (due ? ` · à relancer sur l’étude depuis le ${formatHfsqlDate(e.relance_le)}` : ` · relance le ${formatHfsqlDate(e.relance_le)}`) : '')
  return (
    // Clicks here never reach the line card (which opens the drawer).
    <div className="flex items-center gap-1.5 mt-2 text-[11px]" onClick={(ev) => ev.stopPropagation()}>
      <FlaskConical className={cn('h-3 w-3 flex-shrink-0', due ? 'text-red-600' : 'text-muted-foreground/60')} />
      <span className={cn('truncate', due ? 'text-red-600 font-medium' : 'text-muted-foreground')}>{texte}</span>
      {e?.derniere_relance && (
        <span className="text-muted-foreground/70 flex-shrink-0">· relancé le {formatHfsqlDate(e.derniere_relance)}</span>
      )}
      {!!e?.id && (
        <Link
          to={`/finis/etudes-coloris?etude=${e.id}&statut=${attente === 'type' || attente === 'labo' || attente === 'client' ? 'en_cours' : 'terminees'}`}
          title="Ouvrir l’étude dans Finis › Études coloris"
          className="ml-auto flex-shrink-0 text-accent-blue hover:underline"
        >
          Ouvrir l’étude
        </Link>
      )}
    </div>
  )
}

// ── Affectation drawer (reserve écru/fini rolls) ────────

function AffectationDrawer({
  commandeId, ligne, clientNom, clientId = 0, soldee = false, enPreparation = false, onClose, onSuccess,
}: {
  commandeId: number
  ligne: LigneCommande
  /** the order is « En préparation »: reserving is free, ordering from partners and planning wait for the validation */
  enPreparation?: boolean
  clientNom?: string
  /** Drives the « Étiquettes » tab (clients whose roll labels are switched on). */
  clientId?: number
  /** Commande terminée (est_soldee) → the Affectation tab goes read-only:
   *  no available pool, no affect/remove/ship, no observation edits. */
  soldee?: boolean
  onClose: () => void
  onSuccess: () => void
}) {
  const queryClient = useQueryClient()
  const queryKey = ['commande-client-pieces', commandeId, ligne.IDligne_commande_client]

  const { data, isLoading, isError } = useQuery<AffectationPayload>({
    queryKey,
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/pieces`),
  })

  const kind = data?.kind ?? (ligne.type === 1 ? 'ecru' : 'fini')

  // Batch affect (Stock disponible): tick rolls → one "Affecter (n)" button in
  // the section header links them all in a single round-trip. All-or-nothing
  // server-side, returns the refreshed payload like the per-roll mutations.
  // `lastLinkIdRef` is the anchor for Shift+click range selection (§44).
  const [linkSel, setLinkSel] = useState<Set<number>>(new Set())
  const lastLinkIdRef = useRef<number | null>(null)
  const [linkBatchError, setLinkBatchError] = useState<string | null>(null)
  const linkBatchMut = useMutation({
    mutationFn: (stockIds: number[]) =>
      apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/pieces/${kind}/affecter`, {
        method: 'POST',
        body: JSON.stringify({ stockIds }),
      }),
    // A refusal (e.g. 409 `piece_a_donner` — the roll was flagged « don »
    // since the list loaded, #1276) is shown and the lists reloaded.
    onError: (err: any) => {
      setLinkBatchError(err?.body?.message ?? 'Affectation refusée.')
      setLinkSel(new Set())
      lastLinkIdRef.current = null
      queryClient.invalidateQueries({ queryKey })
    },
    onSuccess: (payload: AffectationPayload) => {
      setLinkBatchError(null)
      setLinkSel(new Set())
      lastLinkIdRef.current = null
      queryClient.setQueryData(queryKey, payload)
      // Reserving a roll to an order line takes it out of the free pool the
      // stock screens list.
      invalidateStockCaches(queryClient)
      onSuccess()
    },
  })
  // The line's normal price, once its last déstockage roll was taken off while it still carried their price.
  const [prixNormal, setPrixNormal] = useState<number | null>(null)
  const unlinkMut = useMutation({
    mutationFn: (stockId: number) => apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/pieces/${kind}/${stockId}`, { method: 'DELETE' }),
    onSuccess: (payload: AffectationPayload) => {
      const avant = data?.prix_destockage
      if (avant && !payload.prix_destockage && prixEgaux(avant.prix_actuel, avant.prix_remise)) setPrixNormal(avant.prix_normal)
      queryClient.setQueryData(queryKey, payload)
      invalidateStockCaches(queryClient)
      onSuccess()
    },
  })

  // Edit a roll's free-text observations. Permission-gated: the "Modifier les
  // observations" toggle in the tab strip arms the per-roll edit affordance;
  // without it the obs/defect icons are display-only.
  const canEditObs = useHasPermission('edit_observations_rouleaux')
  const [obsEditMode, setObsEditMode] = useState(false)
  const [editObsRoll, setEditObsRoll] = useState<RollLite | null>(null)
  // « Ml non facturés » of a fini roll — the dialog shows it to everyone and
  // edits it under edit_ml_non_factures (the API re-checks).
  const canEditMlNf = useHasPermission(ML_NON_FACTURES_PERMISSION)
  const [mlNfRoll, setMlNfRoll] = useState<RollLite | null>(null)
  const obsMut = useMutation({
    mutationFn: ({ stockId, observations }: { stockId: number; observations: string }) =>
      apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/pieces/${kind}/${stockId}/observations`, {
        method: 'PUT',
        body: JSON.stringify({ observations }),
      }),
    onSuccess: (payload: AffectationPayload) => {
      queryClient.setQueryData(queryKey, payload)
      setEditObsRoll(null)
    },
  })

  // Supply view: in-progress sous-traitant orders (tricotage / ennoblissement)
  // feeding this line. Only meaningful for écru/fini lines.
  const supplyEnabled = ligne.type === 1 || ligne.type === 2
  const { data: supply, isLoading: supplyLoading } = useQuery<SupplyPayload>({
    queryKey: ['commande-client-supply', commandeId, ligne.IDligne_commande_client],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/supply`),
    enabled: supplyEnabled,
  })

  // Clients whose rolls get Simone Pérèle-style GS1 labels (LIVA #1200).
  const { data: etiquetteClients } = useQuery<{ clients: number[] }>({
    queryKey: ['etiquettes-sp-clients'],
    queryFn: () => apiFetch('/etiquettes-sp/clients'),
    staleTime: 5 * 60_000,
  })

  const tabs: { key: SupplyTab; label: string; icon: ComponentType<{ className?: string }> }[] = [
    { key: 'affectation', label: 'Affectation', icon: Package },
    ...(ligne.type === 2 ? [{ key: 'enno' as const, label: 'Ennoblissement', icon: Droplets }] : []),
    ...(supplyEnabled ? [{ key: 'trico' as const, label: 'Tricotage', icon: KnitIcon }] : []),
    ...(supplyEnabled ? [{ key: 'fil' as const, label: 'Fil', icon: BobineIcon }] : []),
    ...(supplyEnabled ? [{ key: 'exped' as const, label: 'Expédition', icon: Truck }] : []),
    ...(ligne.type === 2 && etiquetteClients?.clients.includes(clientId) ? [{ key: 'etiq' as const, label: 'Étiquettes', icon: Barcode }] : []),
  ]
  const [tab, setTab] = useState<SupplyTab>('affectation')
  // What the line holds at the knitting and dyeing stages: the bottom zones' « Lancer » / « Ennoblir »
  // are active only where reserved matter sits (decision Vincent 2026-10-28). Shared caches with the zones.
  const { data: filLigne } = useFilLigne(commandeId, ligne.IDligne_commande_client, supplyEnabled && (tab === 'trico' || tab === 'fil'))
  const { data: matiereEcru } = useMatiereEcru(commandeId, ligne.IDligne_commande_client, ligne.type === 2 && tab === 'enno')
  // « Planifier » next to the bottom zones' order buttons (Vincent 2026-10-28): the line's launch date
  // (lib/lancement-ligne.ts), the tab giving the step that waits. Shown only where it means something:
  // on a line still to launch, in the tab of the step the date holds (« Ennoblir le 16/11 »), or in a
  // tab whose step could go now — écru reserved to the line (at a dyer or still with us: holding the
  // dyeing does not need the pieces to be there yet, Vincent 2026-11-27), yarn lots reserved at a
  // knitter, yarn still to order. A date without a step (before 0040) shows in every tab.
  const aPlanifier: Record<EtapeLancement, boolean> = {
    ennoblissement: ecruAEnnoblir(matiereEcru),
    tricotage: tricoteursPrets(filLigne).length > 0,
    fil: (filLigne?.yarns ?? []).some((y) => y.pourcentage > 0 && y.manque_kg > 0.05),
  }
  // The line's écru sits with us, none at a dyer: why « Ennoblir » cannot be clicked yet (null otherwise).
  const aTransferer = ecruATransferer(matiereEcru)
  // « En préparation »: an order button stays visible but waits for the validation (doctrine des délais §5 ter).
  const tantQuePreparation = <T extends { actif: boolean; titre: string }>(l: T): T =>
    enPreparation ? { ...l, actif: false, titre: 'Commande en préparation : validez-la (pied de page) avant de passer commande' } : l
  const planifier = (etape: EtapeLancement) => {
    if (enPreparation) return null
    // « En tricotage »: no launch to hold, the dyeing starts when the knitting ends — only its urgency
    // can be planned (LIVA #1396, API urgence_apres_tricotage).
    if (etape === 'ennoblissement' && !soldee && ligne.statut?.etat === 'tricotage' && ligne.urgence_apres_tricotage) {
      return <UrgencePrevueBouton commandeId={commandeId} ligneId={ligne.IDligne_commande_client} plan={ligne.urgence_apres_tricotage} />
    }
    // Once something is launched the date no longer acts (and launching from the line removes it).
    if (soldee || (ligne.statut?.etat !== 'a_lancer' && ligne.statut?.etat !== 'planifiee')) return null
    const ici = !!ligne.date_lancement && (ligne.etape_lancement === etape || !ligne.etape_lancement)
    if (!ici && !aPlanifier[etape]) return null
    // The doctrine's dyeing launch date (§4: the margin is the écru waiting with us after the knitting),
    // proposed in the dialog, never written by itself (Vincent 2026-10-29).
    const plan = ligne.au_plus_tot?.plan
    const proposee = etape === 'ennoblissement' && plan?.ennoblirLe && plan.attenteEcru > 0
      ? { date: plan.ennoblirLe, pourquoi: `${plan.attenteEcru} j ouvrés de marge laissés à l’écru en stock, selon la doctrine` }
      : null
    return <PlanifierBouton commandeId={commandeId} ligneId={ligne.IDligne_commande_client}
      date={ici ? ligne.date_lancement : null} etapeActuelle={ligne.etape_lancement} etape={etape} proposee={proposee}
      tropTard={ici ? lancementTropTard(ligne) : null} urgence={ici && ligne.urgence_prevue?.tient ? ligne.urgence_prevue : null} />
  }

  // Ennoblissement row clicked → open the roll-affectation modal for that dyer order.
  const [ennoTarget, setEnnoTarget] = useState<SupplyEnnoRow | null>(null)
  // Tricotage row clicked → adjust this line's planning allocation on that knitting order.
  const [tricoTarget, setTricoTarget] = useState<SupplyTricoRow | null>(null)
  // A knitting order knitting our yarn: its reservations, read only (the share is the yarn held there).
  // "Nouvelle commande" on a location row → open the create-order modal scoped to it.
  const [createEnnoLocation, setCreateEnnoLocation] = useState<LieuEnnoblisseur | null>(null)
  // "Nouvelle commande" on a stock-fil location band → knit-order modal
  // scoped to that tricoteur (legacy "Commande de Tricotage Malterre" modal,
  // generalized to any knitter holding matching yarn).
  const [createTricoLocation, setCreateTricoLocation] = useState<LieuTricoteur | null>(null)

  // Quick-ship (legacy Affectation tab "Expédier"): select affected rolls →
  // one new expedition carrying them, then jump to the Expédition tab.
  const [shipSel, setShipSel] = useState<Set<number>>(new Set())
  const lastShipIdRef = useRef<number | null>(null)
  const [confirmShip, setConfirmShip] = useState(false)
  const shipMut = useMutation({
    mutationFn: (stockIds: number[]) =>
      apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/expedier`, {
        method: 'POST',
        body: JSON.stringify({ stockIds }),
      }),
    onSuccess: () => {
      setConfirmShip(false)
      setShipSel(new Set())
      lastShipIdRef.current = null
      queryClient.invalidateQueries({ queryKey })
      queryClient.invalidateQueries({ queryKey: ['commande-client-line-expeditions', commandeId, ligne.IDligne_commande_client] })
      onSuccess()
      setTab('exped')
    },
  })

  const linked = data?.linked ?? []
  const available = data?.available ?? []
  const dim = data?.dim ?? 'poids'
  const uniteLabel = data?.unite_label ?? ligne.unite_label
  const target = data?.target_qty ?? (Number(ligne.quantite) || 0)
  // Combined affecté (rolls + écru at the dyer × rendement + tricotage
  // allocations) — the legacy "854 / 800 Ml" gauge, computed server-side.
  const reserved = data?.affecte_total ?? linked.reduce((s, r) => s + (dim === 'metrage' ? (Number(r.metrage) || 0) : (Number(r.poids) || 0)), 0)
  // Sum of the listed affected rolls only (unlike `reserved`, which also
  // counts écru at the dyer and tricotage allocations) — shown in the
  // section heading so it always matches the rows below.
  const linkedQty = linked.reduce((s, r) => s + (dim === 'metrage' ? (Number(r.metrage) || 0) : (Number(r.poids) || 0)), 0)

  // Shippable = affected rolls not already on an expedition, and validated
  // (#1235 — a roll en contrôle / en reprise never ships). The selection is
  // re-filtered against the live payload so a refetch can't leave stale ids.
  const shippable = linked.filter((r) => !r.expedie && r.expediable)
  const shipSelected = shippable.filter((r) => shipSel.has(r.id))
  const shipQty = shipSelected.reduce((s, r) => s + (dim === 'metrage' ? (Number(r.metrage) || 0) : (Number(r.poids) || 0)), 0)
  // The two selections are mutually exclusive: ticking a roll in one list
  // clears the other list's selection (and its anchor), so the action bar
  // below always maps to exactly one action (Expédier vs Affecter).
  // Shift+click extends from the anchor over the rendered order (§44).
  const toggleShip = (id: number, shiftKey = false) => {
    setLinkSel(new Set())
    lastLinkIdRef.current = null
    const ids = shippable.map((r) => r.id)
    const anchor = lastShipIdRef.current
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = ids.indexOf(anchor)
      const b = ids.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setShipSel((prev) => {
          const next = new Set(prev)
          const deselect = prev.has(id) // clicked end already selected → clear the range
          for (let i = lo; i <= hi; i++) {
            if (deselect) next.delete(ids[i]); else next.add(ids[i])
          }
          return next
        })
        return
      }
    }
    setShipSel((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
    lastShipIdRef.current = id
  }

  // Batch-affect selection, re-filtered against the live available pool so a
  // refetch can't leave stale ids (same discipline as shipSelected above).
  const linkSelected = available.filter((r) => linkSel.has(r.id))
  const linkQty = linkSelected.reduce((s, r) => s + (dim === 'metrage' ? (Number(r.metrage) || 0) : (Number(r.poids) || 0)), 0)
  const toggleLink = (id: number, shiftKey = false) => {
    setShipSel(new Set())
    lastShipIdRef.current = null
    const ids = available.map((r) => r.id)
    const anchor = lastLinkIdRef.current
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = ids.indexOf(anchor)
      const b = ids.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setLinkSel((prev) => {
          const next = new Set(prev)
          const deselect = prev.has(id) // clicked end already selected → clear the range
          for (let i = lo; i <= hi; i++) {
            if (deselect) next.delete(ids[i]); else next.add(ids[i])
          }
          return next
        })
        return
      }
    }
    setLinkSel((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
    lastLinkIdRef.current = id
  }

  // Which list currently drives the action bar (mutual exclusion guarantees
  // at most one is non-empty).
  const selMode: 'ship' | 'link' | null =
    linkSelected.length > 0 ? 'link' : shipSelected.length > 0 ? 'ship' : null
  const selRolls = selMode === 'link' ? linkSelected : shipSelected
  const selQty = selMode === 'link' ? linkQty : shipQty

  // Obs edit toggle rides the first section heading row of the Affectation
  // tab (title left, action right — §23 header pattern) instead of claiming
  // its own band. -my-1 keeps the taller button from inflating the row.
  const obsToggle = (canEditObs || canEditMlNf) && !soldee ? (
    <button
      type="button"
      onClick={() => setObsEditMode((v) => !v)}
      className={cn(
        'flex items-center gap-1.5 px-2.5 py-1 -my-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer',
        obsEditMode
          ? 'bg-accent text-accent-foreground shadow-sm'
          : 'text-muted-foreground hover:bg-accent/10 hover:text-accent',
      )}
    >
      <Pencil className="h-3 w-3" />
      <span>Modifier les observations</span>
    </button>
  ) : null

  return (
    <>
    <div className="flex flex-col h-full min-h-0 overflow-hidden bg-zinc-100/80">
      {/* Tab strip + close (mps_designer §31.4). The tabs scroll sideways when
          the center panel is narrow; the close button stays pinned. */}
      <div className="flex-shrink-0 flex items-center border-b bg-zinc-200/50 p-1 gap-1">
        <div className="min-w-0 flex-1 flex items-center gap-1 overflow-x-auto scrollbar-transparent">
        {tabs.map((t) => {
          const Icon = t.icon
          const active = tab === t.key
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                active ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="whitespace-nowrap">{t.label}</span>
            </button>
          )
        })}
        </div>
        <div className="ml-auto flex-shrink-0 flex items-center pr-1">
          <Button variant="ghost" size="icon" onClick={onClose} className="h-7 w-7" title="Fermer">
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {tab === 'affectation' && (
        <>
          <div className="flex-1 overflow-y-auto p-3 space-y-4 scrollbar-transparent">
            {soldee && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border/60 bg-zinc-200/40 text-[11px] text-muted-foreground">
                <Lock className="h-3.5 w-3.5 flex-shrink-0" />
                Commande terminée — affectation en lecture seule.
              </div>
            )}
            {isLoading && (
              <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="h-14 bg-muted animate-pulse rounded-lg" />)}</div>
            )}
            {isError && (
              <div className="flex flex-col items-center justify-center py-6 text-destructive">
                <AlertCircle className="h-6 w-6 mb-2" /><p className="text-sm">Erreur de chargement</p>
              </div>
            )}
            {!isLoading && !isError && linked.length === 0 && (soldee || available.length === 0) && (
              <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                <Package className="h-8 w-8 mb-2 opacity-50" />
                <p className="text-sm font-medium">{soldee ? 'Aucun rouleau affecté' : 'Aucun rouleau en stock'}</p>
                {!soldee && <p className="text-xs mt-1">Aucun rouleau correspondant à cette référence n'est disponible.</p>}
              </div>
            )}

            {!isLoading && !isError && kind === 'fini' && (
              <PrixDestockageBandeau<AffectationPayload>
                commandeId={commandeId}
                ligneId={ligne.IDligne_commande_client}
                prix={data?.prix_destockage ?? null}
                prixNormal={prixNormal}
                uniteLabel={uniteLabel}
                soldee={soldee}
                onApplied={(payload) => {
                  setPrixNormal(null)
                  queryClient.setQueryData(queryKey, payload)
                  onSuccess()
                }}
              />
            )}

            {linked.length > 0 && (
              <section>
                <div className="flex items-center justify-between mb-1.5">
                  <h3 className="text-[10px] uppercase tracking-wide text-primary/70 font-semibold">
                    Affecté à la commande ({linked.length} · {fmtNum(linkedQty, 1)} {dim === 'metrage' ? 'Ml' : 'kg'})
                  </h3>
                  {obsToggle}
                </div>
                <RollTable
                  rolls={linked}
                  kind={kind === 'fini' ? 'fini' : 'ecru'}
                  columns={COLONNES_AFFECTATION}
                  lotCell={lotSuiviLots}
                  etat={etatAffectation(kind === 'fini' ? 'fini' : 'ecru')}
                  // Expédier: only validated rolls not shipped yet (#1235); a terminée order selects nothing.
                  selection={soldee ? undefined : {
                    selected: shipSel,
                    onToggle: toggleShip,
                    blockedReason: (r) => (r.expedie ? 'Déjà expédié' : !r.expediable ? ROLL_NON_VALIDE_TITLE : undefined),
                    allTitle: 'Tout sélectionner pour expédier',
                    onToggleAll: () => {
                      setLinkSel(new Set()); lastLinkIdRef.current = null
                      const all = shippable.length > 0 && shippable.every((r) => shipSel.has(r.id))
                      setShipSel(all ? new Set() : new Set(shippable.map((r) => r.id)))
                      lastShipIdRef.current = all ? null : (shippable.at(-1)?.id ?? null)
                    },
                  }}
                  notes={(roll) => (
                    <RollNotes roll={roll} kind={kind === 'fini' ? 'fini' : 'ecru'}
                      onEditObs={soldee || !obsEditMode || !canEditObs ? undefined : () => setEditObsRoll(roll)}
                      onOpenMlNf={kind === 'fini' ? () => setMlNfRoll(roll) : undefined}
                      mlNfEditable={canEditMlNf && obsEditMode && !soldee} />
                  )}
                  action={(roll) => (soldee || roll.expedie ? null : (
                    // A shipped roll's affectation is locked (the expedition owns it).
                    <Button size="sm" variant="outline" className="h-7 px-2 text-xs"
                      onClick={(e) => { e.stopPropagation(); unlinkMut.mutate(roll.id) }}
                      disabled={unlinkMut.isPending && unlinkMut.variables === roll.id}>
                      {unlinkMut.isPending && unlinkMut.variables === roll.id
                        ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Unlink className="h-3 w-3 mr-1" />}
                      Retirer
                    </Button>
                  ))}
                />
              </section>
            )}

            {/* Terminée → the available pool disappears: nothing can be
                affected anymore, the tab is a record of what shipped. */}
            {!soldee && available.length > 0 && (
              <section>
                <div className="flex items-center justify-between mb-1.5">
                  <h3 className="text-[10px] uppercase tracking-wide text-primary/70 font-semibold">
                    Stock disponible ({available.length})
                  </h3>
                  {linked.length === 0 ? obsToggle : null}
                </div>
                <RollTable
                  rolls={available}
                  kind={kind === 'fini' ? 'fini' : 'ecru'}
                  columns={COLONNES_AFFECTATION}
                  lotCell={lotSuiviLots}
                  etat={etatAffectation(kind === 'fini' ? 'fini' : 'ecru')}
                  selection={{
                    selected: linkSel,
                    onToggle: toggleLink,
                    allTitle: 'Tout sélectionner pour affecter',
                    onToggleAll: () => {
                      setShipSel(new Set()); lastShipIdRef.current = null
                      const all = available.length > 0 && available.every((r) => linkSel.has(r.id))
                      setLinkSel(all ? new Set() : new Set(available.map((r) => r.id)))
                      lastLinkIdRef.current = all ? null : (available.at(-1)?.id ?? null)
                    },
                  }}
                  notes={(roll) => (
                    <RollNotes roll={roll} kind={kind === 'fini' ? 'fini' : 'ecru'}
                      onEditObs={obsEditMode && canEditObs ? () => setEditObsRoll(roll) : undefined}
                      onOpenMlNf={kind === 'fini' ? () => setMlNfRoll(roll) : undefined}
                      mlNfEditable={canEditMlNf && obsEditMode} />
                  )}
                />
              </section>
            )}

            {!soldee && !isLoading && !isError && linked.length > 0 && available.length === 0 && (
              <p className="text-xs text-muted-foreground italic text-center">Aucun rouleau supplémentaire disponible.</p>
            )}
          </div>

          {/* Selection action bar — appears as soon as rolls are ticked in
              either list. Affecté selection → Expédier (legacy quick-ship);
              Stock disponible selection → Affecter. Mutual exclusion above
              guarantees the bar maps to exactly one action. */}
          {linkBatchError && (
            <p className="flex-shrink-0 px-3 py-1.5 border-t text-xs text-destructive">{linkBatchError}</p>
          )}
          {!soldee && selMode !== null && (
            <div className="flex-shrink-0 px-3 py-2 border-t bg-zinc-200/50 flex items-center gap-2">
              <p className="text-[11px] text-muted-foreground tabular-nums ml-auto whitespace-nowrap">
                {selRolls.length} rouleau{selRolls.length > 1 ? 'x' : ''} · {fmtNum(selQty, 1)} {uniteLabel}
              </p>
              {selMode === 'link' ? (
                <Button size="sm" onClick={() => linkBatchMut.mutate(linkSelected.map((r) => r.id))}
                  disabled={linkBatchMut.isPending} className="flex-shrink-0">
                  {linkBatchMut.isPending
                    ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    : <Link2 className="h-3.5 w-3.5 mr-1.5" />}
                  Affecter
                </Button>
              ) : (
                <Button size="sm" onClick={() => setConfirmShip(true)} disabled={shipMut.isPending} className="flex-shrink-0">
                  {shipMut.isPending
                    ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    : <Truck className="h-3.5 w-3.5 mr-1.5" />}
                  Expédier
                </Button>
              )}
            </div>
          )}
        </>
      )}

      {tab === 'enno' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-4 scrollbar-transparent">
          {/* Two zones (components/commandes/ZonesLigne.tsx): the écru reserved to the line, then
              the dyer orders that turn it into the line's fini. */}
          <EcruLigneZone
            commandeId={commandeId}
            ligneId={ligne.IDligne_commande_client}
            soldee={soldee}
            onChanged={() => {
              queryClient.invalidateQueries({ queryKey: ['commande-client-supply', commandeId, ligne.IDligne_commande_client] })
              queryClient.invalidateQueries({ queryKey })
              onSuccess()
            }}
          />
          <ZoneLigne
            kind="commandes"
            titre="Commandes ennoblisseur"
            actions={soldee ? null : <>{planifier('ennoblissement')}<BoutonsCommande
              icon={Droplets}
              verbe="Ennoblir"
              lieux={[
                ...lieuxAEnnoblir(matiereEcru).map((l) => tantQuePreparation({
                  key: l.IDsous_traitant, nom: l.location_nom, actif: true,
                  titre: `Envoyer chez ${l.location_nom} les ${l.nb} pièce${l.nb > 1 ? 's' : ''} réservée${l.nb > 1 ? 's' : ''} à la ligne (${fmtNum(l.kg, 1)} kg)`,
                  onClick: () => setCreateEnnoLocation({ IDsous_traitant: l.IDsous_traitant, location_nom: l.location_nom }),
                })),
                // Écru reserved but none at a dyer: the order is made where the pieces are, so the
                // button is there, greyed, and says what is missing (order 3957, Vincent 2026-11-27).
                ...(aTransferer ? [{ key: 0, nom: '', actif: false, titre: aTransferer, onClick: () => {} }] : []),
              ]}
            /></>}
          >
            <SupplyTable
              loading={supplyLoading}
              rows={supply?.ennoblissement ?? []}
              emptyLabel="Aucune commande ennoblisseur en cours"
              emptyIcon={Droplets}
              // A fini line only: the pieces of that dyer order, reserved / free / back as fini (Vincent 2026-10-30).
              onRowClick={ligne.type === 2 ? setEnnoTarget : undefined}
              columns={[
                { key: 'no', label: 'N°', align: 'left', render: (r) => <LienCommandeSst id={r.commande_id} famille="ennoblissement" /> },
                { key: 'dc', label: 'Date', align: 'left', render: (r) => fmtSupplyDate(r.date_commande) },
                { key: 'sst', label: 'Ennoblisseur', align: 'left', render: (r) => r.sous_traitant_nom || '—' },
                { key: 'dl', label: 'Délai', align: 'left', render: (r) => fmtSupplyDate(r.date_livraison) },
                { key: 'et', label: 'État', align: 'left', render: (r) => <SupplyEtatPill label={r.etat_label} /> },
                { key: 'di', label: 'Disponible', align: 'right', render: (r) => <span className="font-semibold">{fmtNum(r.qte_disponible, 1)} Ml</span> },
                { key: 'af', label: 'Affecté', align: 'right', render: (r) => <span className="font-semibold">{fmtNum(r.qte_affecte, 1)} Ml</span> },
              ]}
            />
          </ZoneLigne>
        </div>
      )}

      {tab === 'trico' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-4 scrollbar-transparent">
          {/* Two zones: the yarn reserved IN STOCK at a knitter (what a knitting order goes out
              with), then the knitting orders that turn it into écru. */}
          <FilEnStockZone
            commandeId={commandeId}
            ligneId={ligne.IDligne_commande_client}
            soldee={soldee}
          />
          <ZoneLigne
            kind="commandes"
            titre="Commandes tricoteur"
            actions={soldee ? null : <>{planifier('tricotage')}<BoutonsCommande
              icon={KnitIcon}
              verbe="Tricoter"
              lieux={tricoteursPrets(filLigne).map((t) => tantQuePreparation({
                key: t.magasin_id, nom: t.magasin_nom, actif: t.complet,
                titre: t.complet
                  ? `Tricoter chez ${t.magasin_nom} avec le fil réservé à la ligne`
                  : `Tout le fil doit être réservé chez ${t.magasin_nom} : manque ${t.manquants.join(', ')}`,
                onClick: () => setCreateTricoLocation({ magasin_id: t.magasin_id, magasin_nom: t.magasin_nom }),
              }))}
            /></>}
          >
            <SupplyTable
              loading={supplyLoading}
              rows={supply?.tricotage ?? []}
              emptyLabel="Aucune commande tricotage en cours"
              emptyIcon={KnitIcon}
              // One click, one window, « Réservation — Commande N° … »: the line takes a share of the
              // order. Typed on the order when the knitter brings the yarn (an entry point, Vincent
              // 2026-11-13); on an order knitting our yarn the share is the yarn the line holds in it,
              // set from the same window since LIVA #1398 (it was read only, and sent the person to
              // « Réserver du fil », lot by lot).
              onRowClick={(r) => setTricoTarget(r)}
              columns={[
                { key: 'no', label: 'N°', align: 'left', render: (r) => {
                  // The yarn this order took from the line's reservation (it carries the matter now).
                  const pris = (filLigne?.reservations ?? []).filter((x) => x.etat === 'consommee' && x.IDligne_commande_sous_traitant === r.id)
                  const n = <LienCommandeSst id={r.commande_id} famille="tricotage" className={cn(pris.length > 0 && SOULIGNE_INFO)} />
                  if (pris.length === 0) return n
                  const nom = (x: (typeof pris)[number]) => {
                    const y = filLigne?.yarns?.find((f) => f.IDref_fil === x.IDref_fil && f.IDcolori_fil === x.IDcolori_fil)
                    return y ? `${y.reference}${y.coloris ? ` - ${y.coloris}` : ''}` : ''
                  }
                  return (
                    <Tooltip side="top" align="start" content={
                      <div className="w-max min-w-[220px] py-1 font-normal">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Fil pris par la commande</p>
                        <div className="mt-1.5 space-y-1">
                          {pris.map((x) => (
                            <div key={x.id} className="flex items-center gap-2 text-xs tabular-nums">
                              <span className="flex-1">{nom(x)}</span>
                              <span className="text-muted-foreground">lot {x.lot ?? '—'}</span>
                              <span className="w-14 text-right font-semibold">{fmtNum(x.kg, 1)} kg</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    }>{n}</Tooltip>
                  )
                } },
                { key: 'dc', label: 'Date', align: 'left', render: (r) => fmtSupplyDate(r.date_commande) },
                { key: 'sst', label: 'Tricoteur', align: 'left', render: (r) => r.sous_traitant_nom || '—' },
                { key: 'dl', label: 'Délai', align: 'left', render: (r) => fmtSupplyDate(r.date_livraison) },
                // What the order still brings that no client line holds: a click reserves it for this line.
                { key: 'di', label: 'Pour le stock', align: 'right', render: (r) => (
                  <span title="Ce que la commande tricote encore pour le stock : cliquez pour en réserver à la ligne">
                    {fmtNum(r.pour_stock ?? r.poids_disponible, 1)} Kg
                  </span>
                ) },
                // What is still to come from the order, as the zone above shows the yarn still to knit: the
                // pieces already received are tombé de métier now (Ennoblissement tab), never counted twice.
                { key: 'af', label: 'À recevoir', align: 'right', render: (r) => (
                  <span title={`Part de la ligne : ${fmtNum(r.poids_affecte, 1)} kg, dont ${fmtNum(r.poids_recu ?? 0, 1)} kg déjà reçus en pièces`}
                    className={cn((r.poids_recu ?? 0) > 0.05 && SOULIGNE_INFO)}>
                    {fmtNum(r.poids_reste ?? r.poids_affecte, 1)} Kg
                  </span>
                ) },
                { key: 'mp', label: 'Métrage pot.', align: 'right', render: (r) => <span className="font-semibold">{fmtNum(r.metrage_reste ?? r.metrage_potentiel, 1)} Ml</span> },
              ]}
            />
          </ZoneLigne>
        </div>
      )}

      {tab === 'fil' && (
        <FilLigneTab
          commandeId={commandeId} ligneId={ligne.IDligne_commande_client} soldee={soldee} planifier={planifier('fil')}
          clientNom={clientNom}
          articleLabel={[ligne.ref_label, ligne.colori_reference].filter(Boolean).join(' - ') || null}
          // The reservation dialog's footer: the line's gauge, as on the line card (every stage but the yarn).
          jauge={{
            horsFil: ligne.avancement
              ? ligne.avancement.expedie + ligne.avancement.pret + ligne.avancement.ennoblissement + ligne.avancement.tricotage
              : reserved,
            cible: target,
            uniteLabel,
            metrage: dim === 'metrage',
          }}
        />
      )}

      {tab === 'exped' && (
        <ExpeditionTab
          commandeId={commandeId}
          ligneId={ligne.IDligne_commande_client}
          kind={kind === 'fini' ? 'fini' : 'ecru'}
        />
      )}

      {tab === 'etiq' && <EtiquettesSpTab ligneId={ligne.IDligne_commande_client} />}
    </div>
    {editObsRoll && (kind === 'ecru' || kind === 'fini') && (
      <EditRollObsDialog
        roll={editObsRoll}
        kind={kind}
        isPending={obsMut.isPending}
        onCancel={() => setEditObsRoll(null)}
        onSave={(observations) => obsMut.mutate({ stockId: editObsRoll.id, observations })}
      />
    )}
    <MlNonFacturesDialog
      roll={mlNfRoll ? { id: mlNfRoll.id, numero: mlNfRoll.numero, metrage: Number(mlNfRoll.metrage) || 0 } : null}
      onClose={() => setMlNfRoll(null)}
      onSaved={() => queryClient.invalidateQueries({ queryKey })}
      // Editable only from the « Modifier les observations » mode; outside it
      // the amber icon just shows the value and its history.
      readOnly={!obsEditMode || soldee}
    />
    {ennoTarget && (
      <EnnoblissementAffectationDialog
        commandeId={commandeId}
        ligneId={ligne.IDligne_commande_client}
        row={ennoTarget}
        onClose={() => setEnnoTarget(null)}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: matiereEcruQueryKey(commandeId, ligne.IDligne_commande_client) })
          queryClient.invalidateQueries({ queryKey: ['commande-client-supply', commandeId, ligne.IDligne_commande_client] })
          onSuccess()
        }}
      />
    )}
    {tricoTarget && (() => {
      // The knitter brings the yarn: the share is typed on the order. Our yarn: it is yarn held in it.
      const FenetreReservation = tricoTarget.entree ? TricotageAffectationDialog : PartTricotageDialog
      return (
      <FenetreReservation
        commandeId={commandeId}
        ligneId={ligne.IDligne_commande_client}
        row={tricoTarget}
        clientNom={clientNom}
        reserved={reserved}
        target={target}
        dim={dim}
        uniteLabel={uniteLabel}
        rendement={queryClient.getQueryData<FilPayload>(filLigneQueryKey(commandeId, ligne.IDligne_commande_client))?.rendement ?? 0}
        refLabel={ligne.ref_label}
        articleLabel={[ligne.ref_label, ligne.colori_reference].filter(Boolean).join(' - ') || null}
        onClose={() => setTricoTarget(null)}
        onSuccess={() => {
          // The allocation feeds the supply table AND the line's combined
          // affecté gauge (pieces payload).
          queryClient.invalidateQueries({ queryKey: ['commande-client-supply', commandeId, ligne.IDligne_commande_client] })
          queryClient.invalidateQueries({ queryKey })
          queryClient.invalidateQueries({ queryKey: matiereEcruQueryKey(commandeId, ligne.IDligne_commande_client) })
          // Knitted pieces still free are reserved to the line by the save (LIVA #1350).
          invalidateStockCaches(queryClient)
          invalidateSstCommandeCaches(queryClient)
          // A share of an order knitting our yarn is yarn: the Fil / Tricotage zones move too.
          queryClient.invalidateQueries({ queryKey: filLigneQueryKey(commandeId, ligne.IDligne_commande_client) })
          onSuccess()
        }}
      />
      )
    })()}
    {createEnnoLocation && (
      <CreateEnnoblisseurOrderDialog
        commandeId={commandeId}
        ligne={ligne}
        location={createEnnoLocation}
        clientNom={clientNom}
        reserved={reserved}
        target={target}
        dim={dim}
        uniteLabel={uniteLabel}
        onClose={() => setCreateEnnoLocation(null)}
        onSuccess={() => {
          // Refresh the orders table + the affectation panel (new affected
          // rolls) + the location pool, plus the parent line list.
          queryClient.invalidateQueries({ queryKey: ['commande-client-supply', commandeId, ligne.IDligne_commande_client] })
          queryClient.invalidateQueries({ queryKey })
          queryClient.invalidateQueries({ queryKey: matiereEcruQueryKey(commandeId, ligne.IDligne_commande_client) })
          queryClient.invalidateQueries({ queryKey: ['commande-client-enno-available', commandeId, ligne.IDligne_commande_client] })
          // Pieces of other orders may have gone too (2026-11-02): their lines' drawers and list cards.
          for (const root of ['commande-client-supply', 'commande-client-matiere-ecru', 'commande-client-enno-available']) {
            queryClient.invalidateQueries({ queryKey: [root] })
          }
          invalidateCommandeClientCaches(queryClient)
          // The new order must show up on Sous-traitants › Commandes at once
          // (#1178), and the écru rolls it affects are no longer "disponible"
          // on Tombé Métier › Stock.
          invalidateSstCommandeCaches(queryClient)
          invalidateStockCaches(queryClient)
          onSuccess()
        }}
      />
    )}
    <ConfirmDialog
      open={confirmShip}
      variant="default"
      title="Expédier les rouleaux"
      description={`Créer une expédition avec ${shipSelected.length} rouleau${shipSelected.length > 1 ? 'x' : ''} (${fmtNum(shipQty, 1)} ${uniteLabel}) pour cette commande ?`}
      confirmLabel="Expédier"
      isPending={shipMut.isPending}
      error={shipMut.error ? ((shipMut.error as Error & { body?: { message?: string } }).body?.message ?? "L'expédition a échoué.") : null}
      onCancel={() => { setConfirmShip(false); shipMut.reset() }}
      onConfirm={() => shipMut.mutate(shipSelected.map((r) => r.id))}
    />
    {createTricoLocation && (
      <CreateTricotageOrderDialog
        commandeId={commandeId}
        ligne={ligne}
        location={createTricoLocation}
        clientNom={clientNom}
        reserved={reserved}
        target={target}
        dim={dim}
        uniteLabel={uniteLabel}
        onClose={() => setCreateTricoLocation(null)}
        onSuccess={() => {
          // New knit order + its allocation land in the supply table; the yarn
          // reservations change the stock-fil panel too.
          queryClient.invalidateQueries({ queryKey: ['commande-client-supply', commandeId, ligne.IDligne_commande_client] })
          // The launch takes the reserved lots: the Tricotage / Fil tabs' yarn.
          queryClient.invalidateQueries({ queryKey: filLigneQueryKey(commandeId, ligne.IDligne_commande_client) })
          // The new order must show up on Sous-traitants › Commandes at once
          // (#1178); the yarn it reserves changes Fils › Stock's « Besoin ».
          invalidateSstCommandeCaches(queryClient)
          invalidateStockCaches(queryClient)
          onSuccess()
        }}
      />
    )}
    </>
  )
}

type SupplyTab = 'affectation' | 'enno' | 'trico' | 'fil' | 'exped' | 'etiq'

/** A knitter holding the line's reserved yarn: the « Lancer le tricotage » dialog's location. */
interface LieuTricoteur { magasin_id: number; magasin_nom: string }

function fmtSupplyDate(d: string | null): string {
  return d && d.length === 8 && d !== '00000000' ? formatHfsqlDate(d) : '—'
}

// Compact table for the supply tabs (ennoblissement / tricotage). Generic over
// the row shape; columns describe their own rendering + alignment.
/** The sst order's number as a link to it in Sous-traitants; the row itself
 *  opens the affectation dialog, so the link's click stops there. */
function LienCommandeSst({ id, famille, className }: { id: number; famille: 'ennoblissement' | 'tricotage'; className?: string }) {
  return (
    <Link
      to={`/sous-traitants/${famille}?commande=${id}`}
      onClick={(e) => e.stopPropagation()}
      className={cn('tabular-nums font-medium text-accent hover:underline', className)}
      title="Ouvrir la commande dans Sous-traitants"
    >
      {id}
    </Link>
  )
}

function SupplyTable<T extends { id: number }>({
  loading, rows, columns, emptyLabel, emptyIcon: EmptyIcon, onRowClick, selectedId,
}: {
  loading: boolean
  rows: T[]
  columns: { key: string; label: string; align: 'left' | 'right'; render: (r: T) => ReactNode }[]
  emptyLabel: string
  emptyIcon: ComponentType<{ className?: string }>
  onRowClick?: (r: T) => void
  selectedId?: number | null
}) {
  if (loading) {
    return <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="h-10 bg-muted animate-pulse rounded-md" />)}</div>
  }
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
        <EmptyIcon className="h-8 w-8 mb-2 opacity-50" />
        <p className="text-sm font-medium">{emptyLabel}</p>
      </div>
    )
  }
  return (
    <div className="rounded-lg border border-border/60 bg-card shadow-sm overflow-hidden">
      <table className="w-full text-xs">
        <thead className="bg-primary/10 border-b border-primary/10">
          <tr className="text-[10px] uppercase tracking-wide text-primary/80">
            {columns.map((c) => (
              <th key={c.key} className={cn('px-2.5 py-2 font-semibold whitespace-nowrap', c.align === 'right' ? 'text-right' : 'text-left')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.id}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={cn(
                'border-b border-border/40 last:border-0',
                onRowClick ? 'cursor-pointer hover:bg-accent/10' : 'hover:bg-accent/5',
                selectedId === r.id && 'bg-accent/10',
              )}
            >
              {columns.map((c) => (
                <td key={c.key} className={cn('px-2.5 py-2 whitespace-nowrap', c.align === 'right' ? 'text-right tabular-nums' : 'text-left')}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Rolls as a table (Affectation tab, Vincent 2026-10-30) ──
// Same look as the « Pièces de la commande » dialog: type icon + Pièce, Poids and Métrage held together
// on the left, then Lot, Magasin (where the roll leaves from, free stock only), État; notes and the row
// action at the right. A selectable row is the click target (Shift+click range, §44); the header box
// ticks all / none. Light-navy header: the table sits on the drawer's zinc panel (§31.4).

/** Localisation: Clients › Commandes' own column on the shared roll table. */
/** A fini roll's lot opens its sheet in Qualité › Suivi lots (as in
 *  Sous-traitants › Réception); an écru, or a lot without a sheet, stays text. */
function lotSuiviLots(r: RollLite): ReactNode {
  if (!r.lot) return '—'
  if (!((r.idsuivilot ?? 0) > 0)) return r.lot
  return (
    <Link
      to={`/qualite/suivi-lots?lot=${r.idsuivilot}&statut=tous`}
      onClick={(e) => e.stopPropagation()}
      className="text-accent hover:underline"
      title="Ouvrir le lot dans Qualité › Suivi lots"
    >
      {r.lot}
    </Link>
  )
}

const COLONNES_AFFECTATION: RollTableColumn<RollLite>[] = [
  // Where it is; on an expedition = shipped, whatever the roll row still says.
  { key: 'loc', header: 'Localisation', cell: (r) => (r.expedie ? 'Expédié' : r.magasin_nom || '—') },
]
/** A fini's quality état (can it ship?), at the far right; a tombé de métier has none. */
const etatAffectation = (kind: 'ecru' | 'fini') => (kind === 'fini' ? (r: RollLite) => (r.expedie ? null : <EtatPill libelle={r.etat_label} />) : undefined)

/** A roll's notes at the end of its table row: défauts (dyer report, 2e choix), Ml non facturés, observations. */
function RollNotes({ roll, kind, onEditObs, onOpenMlNf, mlNfEditable = false }: {
  roll: RollLite
  kind: 'ecru' | 'fini'
  onEditObs?: () => void
  onOpenMlNf?: () => void
  mlNfEditable?: boolean
}) {
  // A fini roll's notes come from three hands (#1424): the knitter's on its écru, the dyer's, ours.
  const obsSources = kind === 'fini' ? observationsFini(roll) : [{ label: '', text: roll.observations }]
  const aDesObservations = obsSources.some((x) => (x.text ?? '').trim().length > 0)
  const mlNf = Number(roll.ml_non_factures) || 0
  return (
    <>
      {kind === 'fini' && <DestockageBadge rouleau={roll} />}
      {kind === 'fini'
        ? <RollDefautsIcon secondChoix={Number(roll.second_choix) > 0} sources={defautsFini(roll)} />
        : <RollDefautsIcon secondChoix={Number(roll.second_choix) > 0} text={(roll.observation_sst ?? '').trim()} />}
      {onOpenMlNf && (mlNf > 0 || mlNfEditable) && (
        <button type="button"
          title={mlNf > 0 ? `${fmtNum(mlNf, 1)} Ml non facturés${roll.ml_non_factures_motif ? ` (${roll.ml_non_factures_motif})` : ''}` : 'Saisir des Ml non facturés'}
          onClick={(e) => { e.stopPropagation(); onOpenMlNf() }}
          className={cn('h-6 w-6 rounded-md flex items-center justify-center flex-shrink-0 transition-colors cursor-pointer',
            mlNf > 0 ? 'border border-amber-300 bg-amber-50 text-amber-600 hover:bg-amber-100' : 'text-muted-foreground hover:text-amber-600 hover:bg-amber-50')}>
          <BadgeEuro className="h-3.5 w-3.5" />
        </button>
      )}
      {aDesObservations ? (
        kind === 'fini'
          ? <RollObservationsIcon sources={obsSources} onClick={onEditObs} />
          : <RollObservationsIcon text={roll.observations} onClick={onEditObs} />
      ) : onEditObs ? (
        <button type="button" title="Ajouter une observation" onClick={(e) => { e.stopPropagation(); onEditObs() }}
          className="h-6 w-6 rounded-md flex items-center justify-center flex-shrink-0 text-muted-foreground hover:text-blue-600 hover:bg-blue-50 transition-colors">
          <MessageSquare className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </>
  )
}

// ── Expédition tab (legacy "Gestion ligne de commande" Expédition) ──
// Expeditions carrying this line's rolls; clicking one shows its rolls and
// the shipment info (transporteur, adresse, état).

interface LineExpeditionRoll {
  id: number
  numero: string | null
  lot: string | null
  poids: number
  metrage: number
  magasin_nom: string | null
}
interface LineExpedition {
  IDexpedition: number
  date: string | null
  est_valide: number
  est_facture: number
  inclure_rapport: number
  transporteur_nom: string
  adresse_nom: string
  adresse_ville: string
  /** LIVA #1189 — « À définir »: BL, email and demande de transport are refused. */
  adresse_a_definir?: boolean
  nb_rolls: number
  poids: number
  metrage: number
  rolls: LineExpeditionRoll[]
}
interface LineExpeditionsPayload {
  dim: 'metrage' | 'poids'
  unite_label: string
  expeditions: LineExpedition[]
}

function ExpeditionTab({
  commandeId, ligneId, kind,
}: {
  commandeId: number
  ligneId: number
  kind: 'ecru' | 'fini'
}) {
  const { data, isLoading } = useQuery<LineExpeditionsPayload>({
    queryKey: ['commande-client-line-expeditions', commandeId, ligneId],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/lignes/${ligneId}/expeditions`),
  })
  const exps = useMemo(() => data?.expeditions ?? [], [data])
  const dim = data?.dim ?? 'metrage'
  const [selId, setSelId] = useState<number | null>(null)
  // Per-row print/email — same endpoints and flow as Clients › Expéditions
  // (line expeditions are always formal ones, hence the fixed bucket).
  const [emailExpId, setEmailExpId] = useState<number | null>(null)
  const sel = exps.find((e) => e.IDexpedition === selId) ?? exps[0] ?? null

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-4 scrollbar-transparent">
      <section>
        <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold mb-1.5">
          Expéditions de la ligne
        </h3>
        <SupplyTable
          loading={isLoading}
          rows={exps.map((e) => ({ ...e, id: e.IDexpedition }))}
          emptyLabel="Aucune expédition pour cette ligne"
          emptyIcon={Truck}
          onRowClick={(r) => setSelId(r.IDexpedition)}
          selectedId={sel?.IDexpedition ?? null}
          columns={[
            { key: 'no', label: 'N°', align: 'left', render: (r) => <span className="tabular-nums font-medium">{r.IDexpedition}</span> },
            { key: 'dt', label: 'Date', align: 'left', render: (r) => fmtSupplyDate(r.date) },
            { key: 'tr', label: 'Transporteur', align: 'left', render: (r) => r.transporteur_nom || '—' },
            {
              key: 'et', label: 'État', align: 'left', render: (r) => (
                r.est_facture
                  ? <Badge variant="outline" className="text-[10px] py-0 gap-1 border text-white bg-success border-success">Facturée</Badge>
                  : <Badge variant="outline" className="text-[10px] py-0 gap-1 border text-white bg-primary border-primary">Non facturée</Badge>
              ),
            },
            { key: 'nb', label: 'Rouleaux', align: 'right', render: (r) => <span>{r.nb_rolls}</span> },
            {
              key: 'q', label: dim === 'metrage' ? 'Métrage' : 'Poids', align: 'right',
              render: (r) => <span className="font-semibold">{dim === 'metrage' ? `${fmtNum(r.metrage, 1)} Ml` : `${fmtNum(r.poids, 1)} kg`}</span>,
            },
            {
              key: 'actions', label: '', align: 'right',
              render: (r) => (
                <span className="inline-flex items-center gap-0.5">
                  {/* LIVA #1189 — an avis on « À définir » can't leave: the
                      two documents wait for the real address (set on the avis). */}
                  {r.adresse_a_definir && (
                    <span title={ADRESSE_A_DEFINIR_BLOQUE} className="inline-flex h-6 w-6 items-center justify-center text-amber-600">
                      <MapPinOff className="h-3.5 w-3.5" />
                    </span>
                  )}
                  <Button
                    variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-accent hover:bg-accent/10"
                    title={r.adresse_a_definir ? ADRESSE_A_DEFINIR_BLOQUE : 'Imprimer'}
                    disabled={r.adresse_a_definir}
                    onClick={(e) => { e.stopPropagation(); window.open(`${API_URL}/expeditions/formelle/${r.IDexpedition}/pdf`, '_blank') }}
                  >
                    <Printer className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-accent hover:bg-accent/10"
                    title={r.adresse_a_definir ? ADRESSE_A_DEFINIR_BLOQUE : 'Envoyer un email'}
                    disabled={r.adresse_a_definir}
                    onClick={(e) => { e.stopPropagation(); setEmailExpId(r.IDexpedition) }}
                  >
                    <AtSign className="h-3.5 w-3.5" />
                  </Button>
                </span>
              ),
            },
          ]}
        />
      </section>

      {emailExpId !== null && (
        <SendEmailDialog
          open
          onClose={() => setEmailExpId(null)}
          contextLabel={`Expédition N° ${emailExpId}`}
          queryKey={['expedition-email-defaults', 'formelle', emailExpId]}
          loadDefaults={() => apiFetch(`/expeditions/formelle/${emailExpId}/email-defaults`)}
          pdfUrl={`${API_URL}/expeditions/formelle/${emailExpId}/pdf`}
          pdfAttachmentLabel={`BL-${emailExpId}.pdf`}
          optionalServerAttachments={[
            { id: 'info-matieres', label: `Info-matieres-${emailExpId}.pdf`, url: `${API_URL}/expeditions/formelle/${emailExpId}/info-matieres/pdf`, defaultChecked: false },
          ]}
          onSend={(p) => postEmail(`${API_URL}/expeditions/formelle/${emailExpId}/email`, p, {
            includeAttachPdf: true,
            extraBody: {
              attach_info_matieres: p.optionalAttachments?.['info-matieres'] ?? false,
            },
          })}
        />
      )}

      {sel && (
        <section>
          <RollTable
            rolls={sel.rolls}
            kind={kind}
            columns={[{ key: 'loc', header: 'Localisation', cell: (r) => r.magasin_nom || '—' }]}
          />
        </section>
      )}
    </div>
  )
}

// ── Divers lines: shipment drawer + grouped shipment modal ──
// A divers (type 3) line names a catalog article (ref_divers + up to two
// variation axes) instead of stock rolls. It ships through expedition_divers:
//   expédition (header, back-pointing at the commande)
//     └ carton (ligne_expedition_divers)
//         └ article (ref_divers_expedie) — ref + variations + quantity
// The drawer below is the per-line view (legacy Commandes › Expédition tab);
// ExpeditionGroupeeDialog is the whole-order editor (legacy Expéditions
// Groupées modal).

interface DiversShipItem {
  IDref_divers_expedie: number
  IDref_divers: number
  ref_designation: string
  designation: string
  IDVariation1: number
  variation1_label: string | null
  IDVariation2: number
  variation2_label: string | null
  quantite: number
  unite: number
  unite_label: string
  prix: number
}
interface DiversShipCarton {
  IDligne_expedition_divers: number
  detail_ligne: string
  items: DiversShipItem[]
}
interface DiversShipExpedition {
  IDexpedition_divers: number
  date: string | null
  ref_client: string | null
  est_valide: number
  est_facture: number
  /** Facturée → the shipment and all its cartons are read-only. */
  locked: number
  IDtransporteur: number
  transporteur_nom: string
  IDadresse: number
  adresse_nom: string
  adresse_ville: string
  cartons: DiversShipCarton[]
}
interface DiversLinePayload {
  IDligne_commande_client: number
  IDref_divers: number
  ref_designation: string
  IDVariation1: number
  variation1_label: string | null
  IDVariation2: number
  variation2_label: string | null
  unite: number
  unite_label: string
  prix: number
  quantite_commandee: number
  quantite_expediee: number
  /** stock_divers on-hand for this exact article; null = no ledger row (= nothing on hand). */
  stock_disponible: number | null
  expeditions: DiversShipExpedition[]
}

/** Label for a shipped article: its own designation when set, else the catalog
 *  designation, narrowed by whichever variation axes it carries. */
function diversArticleLabel(
  ref: string, v1: string | null | undefined, v2: string | null | undefined,
): string {
  const variations = [v1, v2].filter(Boolean).join(' · ')
  return variations ? `${ref || '—'} · ${variations}` : (ref || '—')
}

function DiversLineDrawer({
  commandeId, ligne, soldee = false, onClose, onSuccess,
}: {
  commandeId: number
  ligne: LigneCommande
  /** Commande terminée → the drawer is a read-only record of what shipped. */
  soldee?: boolean
  onClose: () => void
  onSuccess: () => void
}) {
  const queryClient = useQueryClient()
  const queryKey = ['commande-client-divers-line', commandeId, ligne.IDligne_commande_client]

  const { data, isLoading, isError } = useQuery<DiversLinePayload>({
    queryKey,
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/divers`),
  })

  const [qty, setQty] = useState('')
  const [qtyTouched, setQtyTouched] = useState(false)
  const [confirmShip, setConfirmShip] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailExpId, setEmailExpId] = useState<number | null>(null)
  const [entreeStock, setEntreeStock] = useState(false)
  const canCreerStock = useHasPermission('create_stock_divers')
  const canModifierStock = useHasPermission('edit_stock_divers')

  const uniteLabel = data?.unite_label ?? ligne.unite_label
  const commandee = data?.quantite_commandee ?? (Number(ligne.quantite) || 0)
  const expediee = data?.quantite_expediee ?? (Number(ligne.expedie) || 0)
  const reste = Math.max(0, Math.round((commandee - expediee) * 100) / 100)
  // Nothing leaves without stock (Vincent 2026-11-27, API lib/stock-divers-dispo.ts): an article without
  // a stock row has nothing on hand, like a row at 0. The stock is entered first — the block below.
  const stock = data?.stock_disponible ?? 0
  const enMain = Math.max(0, stock)
  // The API's rule for « Entrée en stock »: adding to stock already there changes a figure, else it creates it.
  const peutEntrer = !soldee && (stock !== 0 ? canModifierStock : canCreerStock)

  // Prefill with what can leave now: what's left to ship, capped by what is on hand. Stops
  // prefilling once the user types, so a refetch can't clobber their input.
  useEffect(() => {
    if (!data || qtyTouched) return
    const suggested = Math.min(reste, enMain)
    setQty(suggested > 0 ? String(suggested) : '')
  }, [data, qtyTouched, reste, enMain])

  const shipMut = useMutation({
    mutationFn: (quantite: number) =>
      apiFetch(`/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}/expedier-divers`, {
        method: 'POST',
        body: JSON.stringify({ quantite }),
      }),
    onSuccess: () => {
      setConfirmShip(false)
      setQtyTouched(false)
      setError(null)
      queryClient.invalidateQueries({ queryKey })
      queryClient.invalidateQueries({ queryKey: ['commande-client-divers-expeditions', commandeId] })
      invalidateStockCaches(queryClient)
      onSuccess()
    },
    onError: (e: unknown) => {
      setConfirmShip(false)
      setError((e as { body?: { message?: string } })?.body?.message ?? 'L’expédition a échoué.')
      // A refusal on stock means the figure on screen was stale (someone else shipped it).
      queryClient.invalidateQueries({ queryKey })
    },
  })

  const qtyNum = Number(qty.replace(',', '.'))
  const depasse = Number.isFinite(qtyNum) && qtyNum > enMain + 0.00005
  const canShip = !soldee && Number.isFinite(qtyNum) && qtyNum > 0 && !depasse
  const stockInsuffisant = !soldee && (depasse || (reste > 0.005 && enMain <= 0))

  // One row per carton; the expedition's own cells (N°, date, état, documents) sit on its first carton.
  const cartons = useMemo(() => (data?.expeditions ?? []).flatMap((exp) => exp.cartons.map((c, i) => ({
    id: c.IDligne_expedition_divers,
    exp,
    premier: i === 0,
    detail: c.detail_ligne,
    quantite: c.items.reduce((s, it) => s + it.quantite, 0),
  }))), [data])

  return (
    <>
      <div className="flex flex-col h-full min-h-0 overflow-hidden bg-zinc-100/80">
        {/* Tab strip + close (mps_designer §31.4) — single tab, the drawer has
            one job: ship this article and show where it already went. */}
        <div className="flex-shrink-0 flex items-center border-b bg-zinc-200/50 p-1 gap-1">
          <span className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-accent text-accent-foreground shadow-sm">
            <Truck className="h-3.5 w-3.5" />
            <span>Expédition</span>
          </span>
          <div className="ml-auto flex items-center pr-1">
            <Button variant="ghost" size="icon" onClick={onClose} className="h-7 w-7" title="Fermer">
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-4 scrollbar-transparent">
          {soldee && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border/60 bg-zinc-200/40 text-[11px] text-muted-foreground">
              <Lock className="h-3.5 w-3.5 flex-shrink-0" />
              Commande terminée — expédition en lecture seule.
            </div>
          )}
          {isLoading && (
            <div className="space-y-2">{[1, 2].map((i) => <div key={i} className="h-14 bg-muted animate-pulse rounded-lg" />)}</div>
          )}
          {isError && (
            <div className="flex flex-col items-center justify-center py-6 text-destructive">
              <AlertCircle className="h-6 w-6 mb-2" /><p className="text-sm">Erreur de chargement</p>
            </div>
          )}

          {/* The line card above already says what the article is, how much was ordered and shipped and at
              what price (Vincent 2026-11-27: the « Article » card repeated it all). The drawer keeps what
              the card does not carry, in the two zones of the other line tabs (ZonesLigne.tsx): what is
              on hand against what is left to ship, then where the line already went — with the zone's
              action, « Expédier », in its header. The stock block is the way to enter stock (one
              clickable block, as the matter block of the other tabs): nothing leaves without it. */}
          {data && (
            <ZoneLigne kind="matiere" titre="Stock">
              <div
                role={peutEntrer ? 'button' : undefined}
                tabIndex={peutEntrer ? 0 : undefined}
                title={peutEntrer ? 'Cliquer pour entrer du stock' : undefined}
                onClick={peutEntrer ? () => setEntreeStock(true) : undefined}
                onKeyDown={peutEntrer ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setEntreeStock(true) } } : undefined}
                className={cn(
                  'group relative flex rounded-lg border border-border/60 bg-card shadow-sm transition-colors',
                  peutEntrer && 'cursor-pointer hover:border-accent/60 hover:bg-accent/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                )}
              >
                {/* A plus, not the pencil of the other tabs' matter blocks (Vincent 2026-11-27): the click
                    ADDS stock, it does not edit a reservation. */}
                {peutEntrer && (
                  <Plus className="absolute -top-2 -right-2 h-5 w-5 p-1 rounded-full bg-accent text-accent-foreground shadow-sm opacity-0 group-hover:opacity-100 transition-opacity" />
                )}
                <div className="min-w-0 flex-1 flex items-center gap-2 px-2.5 py-2 text-xs">
                  <Box className="h-3.5 w-3.5 flex-shrink-0 text-accent" />
                  {reste > 0.005 ? (
                    <>
                      <span className="font-medium">Reste à expédier</span>
                      <span className="ml-auto flex-shrink-0 tabular-nums font-medium">{fmtNum(reste, 1)} {uniteLabel}</span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">Rien à expédier : la ligne est expédiée</span>
                  )}
                </div>
                <div className="flex-shrink-0 flex flex-col items-end justify-center border-l border-border/40 px-3.5 py-2">
                  <span className={cn('text-base font-bold tabular-nums leading-tight', reste > 0.005 && stock >= reste - 0.005 && 'text-green-700')}>
                    {fmtNum(stock, 1)} {uniteLabel}
                  </span>
                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground">en stock</span>
                </div>
              </div>
            </ZoneLigne>
          )}

          {data && (
            <ZoneLigne
              kind="commandes"
              titre="Expéditions"
              // Not a warning any more: the reason « Expédier » is greyed (neutral; the action is the block above).
              resume={stockInsuffisant ? 'Stock insuffisant' : undefined}
              actions={soldee ? null : (
                <>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Quantité à expédier"
                    title="Quantité à expédier"
                    value={qty}
                    onChange={(e) => { setQty(e.target.value); setQtyTouched(true); setError(null) }}
                    className="h-7 w-20 px-2 text-xs text-right tabular-nums rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                  <span className="text-[11px] text-muted-foreground">{uniteLabel}</span>
                  {/* A span carries the hover of a disabled button (a disabled button gets no pointer events). */}
                  <span className="inline-flex" title={stockInsuffisant ? 'Stock insuffisant : entrez d’abord le stock' : undefined}>
                    <Button size="sm" className={zoneActionClass} disabled={!canShip || shipMut.isPending} onClick={() => setConfirmShip(true)}>
                      {shipMut.isPending
                        ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                        : <Truck className="h-3.5 w-3.5 mr-1.5" />}
                      Expédier
                    </Button>
                  </span>
                </>
              )}
            >
              <SupplyTable
                loading={false}
                rows={cartons}
                emptyLabel="Aucune expédition pour cette ligne"
                emptyIcon={Truck}
                columns={[
                  { key: 'no', label: 'N°', align: 'left', render: (r) => (r.premier ? <span className="tabular-nums font-medium">{r.exp.IDexpedition_divers}</span> : '') },
                  { key: 'dt', label: 'Date', align: 'left', render: (r) => (r.premier ? fmtSupplyDate(r.exp.date) : '') },
                  {
                    key: 'ct', label: 'Conteneur', align: 'left', render: (r) => (
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Package className="h-3.5 w-3.5 text-amber-600 flex-shrink-0" />
                        {r.detail || '—'}
                      </span>
                    ),
                  },
                  {
                    key: 'et', label: 'État', align: 'left', render: (r) => (!r.premier ? '' : (
                      r.exp.est_facture
                        ? <Badge variant="outline" className="text-[10px] py-0 gap-1 border text-white bg-success border-success">Facturée</Badge>
                        : <Badge variant="outline" className="text-[10px] py-0 gap-1 border text-white bg-primary border-primary">Non facturée</Badge>
                    )),
                  },
                  { key: 'q', label: 'Quantité', align: 'right', render: (r) => <span className="font-semibold">{fmtNum(r.quantite, 1)} {uniteLabel}</span> },
                  {
                    key: 'actions', label: '', align: 'right', render: (r) => (!r.premier ? '' : (
                      <span className="inline-flex items-center gap-0.5">
                        <ImprimerBlDivers
                          expeditionId={r.exp.IDexpedition_divers}
                          variant="ghost"
                          className="h-6 w-6 text-muted-foreground hover:text-accent hover:bg-accent/10"
                          iconClassName="h-3.5 w-3.5"
                          title="Imprimer le bon de livraison"
                        />
                        <Button
                          variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-accent hover:bg-accent/10"
                          title="Envoyer un email"
                          onClick={() => setEmailExpId(r.exp.IDexpedition_divers)}
                        >
                          <AtSign className="h-3.5 w-3.5" />
                        </Button>
                      </span>
                    )),
                  },
                ]}
              />
            </ZoneLigne>
          )}

          {error && (
            <div className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" /><span>{error}</span>
            </div>
          )}
        </div>
      </div>

      {emailExpId !== null && (
        <SendEmailDialog
          open
          onClose={() => setEmailExpId(null)}
          contextLabel={`Expédition N° ${emailExpId}`}
          queryKey={['expedition-email-defaults', 'divers', emailExpId]}
          loadDefaults={() => apiFetch(`/expeditions/divers/${emailExpId}/email-defaults`)}
          pdfUrl={`${API_URL}/expeditions/divers/${emailExpId}/pdf`}
          pdfAttachmentLabel={`BL-${emailExpId}.pdf`}
          onSend={(p) => postEmail(`${API_URL}/expeditions/divers/${emailExpId}/email`, p, { includeAttachPdf: true })}
        />
      )}

      <ConfirmDialog
        open={confirmShip}
        variant="default"
        title="Expédier l'article"
        // One short line: what leaves. How it is filed (carton, expedition) is not the person's concern here.
        description={`${fmtNum(qtyNum, 1)} ${uniteLabel} de ${diversArticleLabel(data?.ref_designation ?? '', data?.variation1_label, data?.variation2_label)}.`}
        confirmLabel="Expédier"
        isPending={shipMut.isPending}
        onCancel={() => setConfirmShip(false)}
        onConfirm={() => shipMut.mutate(qtyNum)}
      />

      {entreeStock && data && (
        <EntreeStockDiversDialog
          article={{ IDref_divers: data.IDref_divers, IDVariation1: data.IDVariation1, IDVariation2: data.IDVariation2 }}
          libelle={diversArticleLabel(data.ref_designation, data.variation1_label, data.variation2_label)}
          uniteLabel={uniteLabel}
          suggestion={Math.max(0, Math.round((reste - enMain) * 100) / 100)}
          onClose={() => setEntreeStock(false)}
          onDone={() => {
            setEntreeStock(false)
            setQtyTouched(false)
            setError(null)
            queryClient.invalidateQueries({ queryKey })
            queryClient.invalidateQueries({ queryKey: ['commande-client-divers-expeditions', commandeId] })
            invalidateStockCaches(queryClient)
            onSuccess()
          }}
        />
      )}
    </>
  )
}

/** « Entrée en stock » of a divers article, from where its stock is read (the order line's drawer):
 *  goods came in, the quantity is ADDED to what is on hand. The step before a divers shipment, since
 *  nothing leaves without stock (API `POST /stock-divers/entree`, Vincent 2026-11-27). */
function EntreeStockDiversDialog({ article, libelle, uniteLabel, suggestion, onClose, onDone }: {
  article: { IDref_divers: number; IDVariation1: number; IDVariation2: number }
  libelle: string
  uniteLabel: string
  /** what is missing to ship the rest of the line (0 = nothing to suggest) */
  suggestion: number
  onClose: () => void
  onDone: () => void
}) {
  const [qty, setQty] = useState(suggestion > 0 ? String(suggestion) : '')
  const [error, setError] = useState<string | null>(null)
  const qtyNum = Number(qty.replace(',', '.'))
  const valide = Number.isFinite(qtyNum) && qtyNum > 0
  const mut = useMutation({
    mutationFn: () => apiFetch('/stock-divers/entree', { method: 'POST', body: JSON.stringify({ ...article, quantite: qtyNum }) }),
    onSuccess: onDone,
    onError: (e: unknown) => setError((e as { body?: { message?: string } })?.body?.message ?? 'L’entrée en stock a échoué.'),
  })
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-sm" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Box className="h-5 w-5 text-accent" />Entrée en stock
          </DialogTitle>
        </DialogHeader>
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); if (valide && !mut.isPending) mut.mutate() }}>
          <p className="text-sm text-muted-foreground">{libelle}</p>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Quantité reçue{uniteLabel ? ` (${uniteLabel})` : ''}</label>
            <input
              type="text"
              inputMode="decimal"
              autoFocus
              value={qty}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => { setQty(e.target.value); setError(null) }}
              className="w-full h-9 px-2.5 text-sm tabular-nums rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          {error && (
            <div className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" /><span>{error}</span>
            </div>
          )}
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={onClose}>Annuler</Button>
            <Button type="submit" disabled={!valide || mut.isPending}>
              {mut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}Enregistrer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ── Expédition groupée (legacy FEN_Expéditions_Groupées) ──

/** One divers line of the order, with what it still owes and what's on hand. */
interface DiversOrderLine {
  IDligne_commande_client: number
  IDref_divers: number
  ref_designation: string
  IDVariation1: number
  variation1_label: string | null
  IDVariation2: number
  variation2_label: string | null
  unite: number
  unite_label: string
  prix: number
  quantite_commandee: number
  quantite_expediee: number
  reste: number
  stock_disponible: number | null
}
interface DiversGroupPayload {
  lignes: DiversOrderLine[]
  expeditions: DiversShipExpedition[]
  defaults: { IDclient: number; IDadresse: number; IDtransporteur: number; ref_client: string } | null
}
interface TransporteurLite { IDtransporteur: number; nom: string }

/** One line of `PUT /expeditions/divers/lignes/:id/contenu` — the carton's
 *  whole content in a single call, keyed on the article combo. */
interface DiversContenuItem {
  IDref_divers: number
  IDVariation1: number
  IDVariation2: number
  quantite: number
  prix: number
}

/** A row of the carton content editor: one (ref × variation1 × variation2)
 *  combo, merging what the order asks for with what the carton already holds. */
interface ContentRow {
  key: string
  IDref_divers: number
  IDVariation1: number
  IDVariation2: number
  ref_designation: string
  variation1_label: string | null
  variation2_label: string | null
  prix: number
  /** Quantity on the order for this combo — 0 for an off-order carton item. */
  commandee: number
  /** Already shipped on this order by the OTHER cartons. */
  ailleurs: number
  stock: number | null
  /** What this carton holds today, summed over duplicate rows. */
  current: number
  /** In the carton but not on the order — 61 such items live. */
  horsCommande: boolean
}

const comboKey = (ref: number, v1: number, v2: number) => `${ref}|${v1}|${v2}`
/** Kill float noise so `qty !== current` doesn't report a phantom edit. */
const round2q = (v: number) => Math.round(v * 100) / 100
/** Read a typed quantity; anything unparseable (or negative) counts as 0, so a
 *  half-typed cell never sends garbage and never blocks the save. */
const parseQty = (raw: string): number => {
  const v = Number(raw.trim().replace(',', '.'))
  return Number.isFinite(v) && v > 0 ? round2q(v) : 0
}

/** Whole-order divers shipment editor: pick/create the expédition, set its
 *  header, organise cartons, and fill each carton from the order's articles.
 *
 *  Chrome follows `mps_designer §18.D` — navy band + zinc body of white cards
 *  + zinc footer strip. A dialog this size is a working surface, not a form;
 *  on a plain white sheet its panels had nothing to separate them.
 *
 *  Content editing is a per-carton **edit mode** (tickets #1098 / #1099), not
 *  an "ajouter un article" combobox. The combobox listed the order's lines in
 *  a popover that ran off the bottom of the screen, so a line that existed was
 *  simply unreachable — and picking articles one at a time meant re-opening it
 *  for every row. The editor shows every article of the order at once with an
 *  editable quantity, which is also what the legacy `FEN_Expedition_Groupé`
 *  did (`TABLE_RefExpedie` = the order's divers lines LEFT JOINed to the
 *  selected carton's `ref_divers_expedie`). */
function ExpeditionGroupeeDialog({
  open, commande, onClose, onMutationSuccess,
}: {
  open: boolean
  commande: CommandeDetail
  onClose: () => void
  onMutationSuccess: () => void
}) {
  const commandeId = commande.IDcommande_client
  const queryClient = useQueryClient()
  const queryKey = ['commande-client-divers-expeditions', commandeId]

  const { data, isLoading } = useQuery<DiversGroupPayload>({
    queryKey,
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/expeditions-divers`),
    enabled: open,
  })
  const { data: transporteurs } = useQuery<TransporteurLite[]>({
    queryKey: ['exp-transporteurs'],
    queryFn: () => apiFetch('/expeditions/lookups/transporteurs'),
    enabled: open,
    staleTime: 5 * 60 * 1000,
  })
  const { data: adresses } = useQuery<AdresseLookup[]>({
    // With the placeholder so an avis inherited on « À définir » names it
    // instead of « — aucune — »; it is only listed while it IS the value.
    queryKey: ['cc-adresses', commande.IDclient, 'a_definir'],
    queryFn: () => apiFetch(`/commandes-client/lookups/adresses?client=${commande.IDclient}&a_definir=1`),
    enabled: open && commande.IDclient > 0,
  })

  const [expId, setExpId] = useState<number | null>(null)
  const [cartonId, setCartonId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Header drafts — text/date fields save on blur, selects on change, so the
  // modal never holds unsaved work the user can lose by closing it.
  const [draftDate, setDraftDate] = useState('')
  const [draftRef, setDraftRef] = useState('')
  const [deleteCarton, setDeleteCarton] = useState<DiversShipCarton | null>(null)
  // Carton content edit mode: `draftQty` is keyed on the (ref, v1, v2) combo,
  // and holds raw strings so a half-typed "1," is not clobbered mid-keystroke.
  const [editingContent, setEditingContent] = useState(false)
  const [draftQty, setDraftQty] = useState<Record<string, string>>({})
  const [contentFilter, setContentFilter] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  const expeditions = useMemo(() => data?.expeditions ?? [], [data])
  const selectedExp = expeditions.find((e) => e.IDexpedition_divers === expId) ?? null
  const selectedCarton = selectedExp?.cartons.find((c) => c.IDligne_expedition_divers === cartonId)
    ?? selectedExp?.cartons[0] ?? null
  const locked = selectedExp ? selectedExp.locked === 1 : false
  const soldee = Number(commande.est_soldee) === 1
  const readOnly = locked || soldee

  // Land on the order's open shipment (or the most recent one) and keep the
  // selection valid as shipments/cartons come and go.
  useEffect(() => {
    if (!open) return
    if (expeditions.length === 0) { setExpId(null); return }
    const stillThere = expId !== null && expeditions.some((e) => e.IDexpedition_divers === expId)
    if (!stillThere) setExpId((expeditions.find((e) => e.locked === 0) ?? expeditions[0]).IDexpedition_divers)
  }, [open, expeditions, expId])

  useEffect(() => {
    if (!selectedExp) { setCartonId(null); return }
    const stillThere = cartonId !== null && selectedExp.cartons.some((c) => c.IDligne_expedition_divers === cartonId)
    if (!stillThere) setCartonId(selectedExp.cartons[0]?.IDligne_expedition_divers ?? null)
  }, [selectedExp, cartonId])

  // Re-seed the header drafts whenever the selected shipment changes.
  useEffect(() => {
    setDraftDate(hfsqlDateToInput(selectedExp?.date ?? null))
    setDraftRef(selectedExp?.ref_client ?? '')
  }, [selectedExp?.IDexpedition_divers, selectedExp?.date, selectedExp?.ref_client])

  useEffect(() => {
    if (!open) { setError(null); setEditingContent(false); setDraftQty({}); setContentFilter('') }
  }, [open])

  const refresh = useCallback(() => {
    // Also drops the per-line drawer cache — a grouped edit changes what a
    // line shows as expédié — and the stock caches, since shipping a divers
    // article decrements `stock_divers` (cache-sync rule in CLAUDE.md).
    queryClient.invalidateQueries({ queryKey: ['commande-client-divers-expeditions', commandeId] })
    queryClient.invalidateQueries({ queryKey: ['commande-client-divers-line', commandeId] })
    invalidateStockCaches(queryClient)
    onMutationSuccess()
  }, [queryClient, onMutationSuccess, commandeId])

  // The server's own sentence (« Stock insuffisant pour … », « Expédition facturée… »), never « API 409 ».
  const fail = (e: unknown) => {
    const body = (e as { body?: { message?: string; error?: string } })?.body
    setError(body?.message ?? body?.error ?? (e instanceof Error ? e.message : 'Erreur'))
  }

  const createExpMut = useMutation({
    mutationFn: () => apiFetch<{ IDexpedition_divers: number }>(`/commandes-client/${commandeId}/expeditions-divers`, { method: 'POST' }),
    onSuccess: (r) => { setExpId(r.IDexpedition_divers); setError(null); refresh() },
    onError: fail,
  })
  const headerMut = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch(`/expeditions/divers/${selectedExp!.IDexpedition_divers}`, { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => { setError(null); refresh() },
    onError: fail,
  })
  const addCartonMut = useMutation({
    mutationFn: (detail_ligne: string) =>
      apiFetch(`/expeditions/divers/${selectedExp!.IDexpedition_divers}/lignes`, { method: 'POST', body: JSON.stringify({ detail_ligne }) }),
    onSuccess: () => { setError(null); refresh() },
    onError: fail,
  })
  const renameCartonMut = useMutation({
    mutationFn: ({ id, detail_ligne }: { id: number; detail_ligne: string }) =>
      apiFetch(`/expeditions/divers/lignes/${id}`, { method: 'PUT', body: JSON.stringify({ detail_ligne }) }),
    onSuccess: () => { setError(null); refresh() },
    onError: fail,
  })
  const deleteCartonMut = useMutation({
    mutationFn: (id: number) => apiFetch(`/expeditions/divers/lignes/${id}`, { method: 'DELETE' }),
    onSuccess: () => { setDeleteCarton(null); setError(null); refresh() },
    onError: fail,
  })
  const saveContenuMut = useMutation({
    mutationFn: (items: DiversContenuItem[]) =>
      apiFetch(`/expeditions/divers/lignes/${selectedCarton!.IDligne_expedition_divers}/contenu`, {
        method: 'PUT', body: JSON.stringify({ items }),
      }),
    onSuccess: () => { setEditingContent(false); setDraftQty({}); setContentFilter(''); setError(null); refresh() },
    onError: fail,
  })

  const lignes = useMemo(() => data?.lignes ?? [], [data])

  // One row per (ref, variation1, variation2) combo — the unit the user reads
  // and the unit the invoice groups on. Two sources are merged:
  //  - the order's divers lines (7 live orders carry the same combo on two
  //    lines, so quantities are summed rather than listed twice), and
  //  - anything already in the carton whose combo is NOT on the order (61 of
  //    1 589 live items), which would otherwise be invisible here and
  //    therefore impossible to correct.
  const contentRows = useMemo<ContentRow[]>(() => {
    const inCarton = new Map<string, number>()
    for (const it of selectedCarton?.items ?? []) {
      const k = comboKey(it.IDref_divers, it.IDVariation1, it.IDVariation2)
      inCarton.set(k, round2q((inCarton.get(k) ?? 0) + it.quantite))
    }
    const rows = new Map<string, ContentRow>()
    for (const l of lignes) {
      const k = comboKey(l.IDref_divers, l.IDVariation1, l.IDVariation2)
      const prev = rows.get(k)
      if (prev) { prev.commandee = round2q(prev.commandee + l.quantite_commandee); continue }
      const current = inCarton.get(k) ?? 0
      rows.set(k, {
        key: k,
        IDref_divers: l.IDref_divers,
        IDVariation1: l.IDVariation1,
        IDVariation2: l.IDVariation2,
        ref_designation: l.ref_designation,
        variation1_label: l.variation1_label,
        variation2_label: l.variation2_label,
        prix: l.prix,
        commandee: l.quantite_commandee,
        // `quantite_expediee` counts the whole order, this carton included —
        // subtract it so the ceiling stays put while the user types.
        ailleurs: round2q(Math.max(0, l.quantite_expediee - current)),
        stock: l.stock_disponible,
        current,
        horsCommande: false,
      })
    }
    for (const [k, qty] of inCarton) {
      if (rows.has(k)) continue
      const it = (selectedCarton?.items ?? []).find(
        (i) => comboKey(i.IDref_divers, i.IDVariation1, i.IDVariation2) === k,
      )
      if (!it) continue
      rows.set(k, {
        key: k,
        IDref_divers: it.IDref_divers,
        IDVariation1: it.IDVariation1,
        IDVariation2: it.IDVariation2,
        ref_designation: it.designation.trim() || it.ref_designation,
        variation1_label: it.variation1_label,
        variation2_label: it.variation2_label,
        prix: it.prix,
        commandee: 0,
        ailleurs: 0,
        stock: null,
        current: qty,
        horsCommande: true,
      })
    }
    return [...rows.values()]
  }, [lignes, selectedCarton])

  /** What may still go into THIS carton for a combo: the order quantity minus
   *  what the other cartons already carry. 0 for an off-order row. */
  const resteOf = (r: ContentRow) => round2q(Math.max(0, r.commandee - r.ailleurs))
  /** What this carton may hold of a combo: the stock on hand PLUS what the carton already carries (the
   *  stored stock has the carton's current content taken off — shipping decrements `stock_divers` at
   *  write time). An article without a stock row has nothing on hand. Null for an off-order row: its
   *  stock is not loaded here, the server decides. Nothing leaves without stock (Vincent 2026-11-27). */
  const stockBaseOf = (r: ContentRow) => (r.horsCommande ? null : round2q(Math.max(0, r.stock ?? 0) + r.current))

  const filteredRows = useMemo(() => {
    const q = contentFilter.trim().toLowerCase()
    if (!q) return contentRows
    const terms = q.split(/\s+/)
    return contentRows.filter((r) => {
      const hay = `${r.ref_designation} ${r.variation1_label ?? ''} ${r.variation2_label ?? ''}`.toLowerCase()
      return terms.every((t) => hay.includes(t))
    })
  }, [contentRows, contentFilter])

  const qtyOf = (r: ContentRow) => (editingContent ? parseQty(draftQty[r.key] ?? '') : r.current)
  const contentDirty = editingContent && contentRows.some((r) => qtyOf(r) !== r.current)
  const draftTotalQty = round2q(contentRows.reduce((s, r) => s + qtyOf(r), 0))
  const draftTotalEur = round2q(contentRows.reduce((s, r) => s + qtyOf(r) * r.prix, 0))

  const startEditContent = () => {
    const seed: Record<string, string> = {}
    for (const r of contentRows) seed[r.key] = r.current > 0 ? String(r.current) : ''
    setDraftQty(seed)
    setContentFilter('')
    setEditingContent(true)
  }
  const cancelEditContent = () => { setEditingContent(false); setDraftQty({}); setContentFilter('') }
  /** Fill every VISIBLE row with what it still owes — the one-click "ce carton
   *  emporte le reste de la commande". Scoped to the filter so it can be aimed. */
  const fillRemaining = () => {
    setDraftQty((prev) => {
      const next = { ...prev }
      for (const r of filteredRows) {
        // …capped by what the stock allows: a row filled beyond it could not be saved.
        const reste = Math.min(resteOf(r), stockBaseOf(r) ?? Infinity)
        if (reste > 0) next[r.key] = String(reste)
      }
      return next
    })
  }
  const saveContent = () => {
    saveContenuMut.mutate(contentRows.map((r) => ({
      IDref_divers: r.IDref_divers,
      IDVariation1: r.IDVariation1,
      IDVariation2: r.IDVariation2,
      quantite: qtyOf(r),
      prix: r.prix,
    })))
  }

  /** A typed quantity beyond the stock: the carton cannot be saved (the API would refuse it whole). */
  const depasseStock = editingContent && contentRows.some((r) => {
    const base = stockBaseOf(r)
    return base !== null && qtyOf(r) > base + 0.00005
  })

  const requestClose = () => {
    if (contentDirty) { setConfirmDiscard(true); return }
    onClose()
  }

  if (!open) return null

  const cartonTotal = (c: DiversShipCarton) => c.items.reduce((s, i) => s + i.quantite, 0)
  const expTotalEur = selectedExp
    ? selectedExp.cartons.reduce((s, c) => s + c.items.reduce((is, i) => is + i.quantite * i.prix, 0), 0)
    : 0
  const cartonCount = selectedExp?.cartons.length ?? 0

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (!o) requestClose() }}>
        {/* Edge treatment — mps_designer §18.D. `border-0` drops the primitive's
            hairline border, and `bg-zinc-100` replaces its near-white
            `bg-background`: the body and footer layers are translucent zinc, so
            whatever the dialog itself is painted in shows through them and at
            the rounded corners. White there reads as a leftover frame. */}
        <DialogContent className="max-w-5xl w-[92vw] h-[85vh] p-0 border-0 bg-primary overflow-hidden flex flex-col">
          {/* Header band — mps_designer §43 / §18.D */}
          <div className="flex-shrink-0 flex items-center gap-2.5 rounded-t-lg border-b-2 border-gold bg-primary px-4 py-2.5">
            <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
              <Boxes className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">
                Expédition groupée
              </h2>
              <p className="text-xs text-white/70 truncate">
                N° {commande.numero ?? commande.IDcommande_client} · {commande.client_nom || '—'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <ImprimerBlDivers
                expeditionId={selectedExp?.IDexpedition_divers ?? 0}
                disabled={!selectedExp}
                variant="ghost"
                className="h-8 w-8 text-white/80 hover:bg-white/15 hover:text-white"
                title="Bon de livraison"
              />
              <Button
                variant="ghost" size="icon"
                className="h-8 w-8 text-white/80 hover:bg-white/15 hover:text-white"
                title="Fermer" onClick={requestClose}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {isLoading ? (
            <div className="flex-1 flex items-center justify-center bg-zinc-100"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
          ) : expeditions.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-zinc-100 text-muted-foreground">
              <Truck className="h-12 w-12 opacity-40" />
              <p className="text-sm font-medium">Aucune expédition sur cette commande</p>
              {!soldee && (
                <Button size="sm" onClick={() => createExpMut.mutate()} disabled={createExpMut.isPending}>
                  {createExpMut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Plus className="h-3.5 w-3.5 mr-1.5" />}
                  Nouvelle expédition
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="flex-1 min-h-0 flex flex-col gap-3 bg-zinc-100 p-4">
                {/* Shipment header. Deliberately dense — 3 columns × 2 rows of
                    `size="sm"` controls rather than 2 × 3 of full-height ones:
                    it is context the user sets once, and every pixel it gives
                    back goes to the carton table underneath, which is the part
                    that actually scrolls. */}
                <div className="flex-shrink-0 rounded-lg border border-border/60 bg-card px-3 py-2.5 shadow-sm grid grid-cols-3 gap-x-3 gap-y-2">
                  <div className="space-y-0.5">
                    <label className="text-[11px] font-medium text-muted-foreground">Expédition</label>
                    <div className="flex items-center gap-1.5">
                      <div className="flex-1 min-w-0">
                        <PopoverSelect
                          options={expeditions.map((e) => ({
                            id: e.IDexpedition_divers,
                            primary: `N° ${e.IDexpedition_divers}${e.date ? ` du ${formatHfsqlDate(e.date)}` : ''}`,
                            secondary: e.est_facture ? 'facturée' : undefined,
                          }))}
                          value={expId ?? 0}
                          onChange={(id) => setExpId(id || null)}
                          disabled={editingContent}
                          disabledTitle="Terminez la saisie du carton d'abord"
                          size="sm" widthClass="w-full"
                          hideEmpty
                        />
                      </div>
                      {!soldee && (
                        <Button variant="outline" size="icon" className="h-7 w-7 flex-shrink-0" title="Nouvelle expédition"
                          onClick={() => createExpMut.mutate()} disabled={createExpMut.isPending || editingContent}>
                          {createExpMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <label className="text-[11px] font-medium text-muted-foreground">Date</label>
                    <input
                      type="date"
                      value={draftDate}
                      disabled={readOnly}
                      onChange={(e) => setDraftDate(e.target.value)}
                      onBlur={() => {
                        if (readOnly || !selectedExp) return
                        if (draftDate === hfsqlDateToInput(selectedExp.date)) return
                        headerMut.mutate({ date: inputDateToHfsql(draftDate) })
                      }}
                      className={cn('w-full h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring', readOnly && 'bg-zinc-100 text-muted-foreground')}
                    />
                  </div>
                  <div className="space-y-0.5">
                    <label className="text-[11px] font-medium text-muted-foreground">Transporteur</label>
                    <PopoverSelect
                      options={(transporteurs ?? []).map((t) => ({ id: t.IDtransporteur, primary: t.nom }))}
                      value={selectedExp?.IDtransporteur ?? 0}
                      onChange={(id) => { if (!readOnly) headerMut.mutate({ IDtransporteur: id }) }}
                      disabled={readOnly}
                      size="sm" widthClass="w-full"
                      emptyLabel="— aucun —"
                    />
                  </div>
                  <div className="space-y-0.5">
                    <label className="text-[11px] font-medium text-muted-foreground">Référence client</label>
                    <input
                      type="text"
                      value={draftRef}
                      disabled={readOnly}
                      onChange={(e) => setDraftRef(e.target.value)}
                      onBlur={() => {
                        if (readOnly || !selectedExp) return
                        if (draftRef === (selectedExp.ref_client ?? '')) return
                        headerMut.mutate({ ref_client: draftRef })
                      }}
                      className={cn('w-full h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring', readOnly && 'bg-zinc-100 text-muted-foreground')}
                    />
                  </div>
                  <div className="space-y-0.5 col-span-2">
                    <label className="text-[11px] font-medium text-muted-foreground">Adresse de livraison</label>
                    <PopoverSelect
                      options={livraisonAdresses(adresses ?? [])
                        .filter((a) => !a.a_definir || a.IDadresse === selectedExp?.IDadresse)
                        .map(adresseOption)}
                      value={selectedExp?.IDadresse ?? 0}
                      onChange={(id) => { if (!readOnly) headerMut.mutate({ IDadresse: id }) }}
                      disabled={readOnly}
                      size="sm" widthClass="w-full"
                      emptyLabel="— aucune —"
                    />
                  </div>
                </div>

                {readOnly && (
                  <div className="flex-shrink-0 flex items-center gap-2 px-3 py-2 rounded-lg border border-border/60 bg-zinc-200/60 text-[11px] text-muted-foreground">
                    <Lock className="h-3.5 w-3.5 flex-shrink-0" />
                    {soldee ? 'Commande terminée — expédition en lecture seule.' : 'Expédition facturée — non modifiable.'}
                  </div>
                )}

                {/* Cartons (left) + the selected carton's articles (right) */}
                <div className="flex-1 min-h-0 flex gap-3">
                  <div className="w-56 flex-shrink-0 flex flex-col rounded-lg border border-border/60 bg-card shadow-sm overflow-hidden">
                    <div className="flex-shrink-0 px-3 py-2 border-b border-border/60 bg-zinc-200/50 text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
                      Conteneurs ({cartonCount})
                    </div>
                    <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5 scrollbar-transparent">
                      {(selectedExp?.cartons ?? []).map((c) => {
                        const active = selectedCarton?.IDligne_expedition_divers === c.IDligne_expedition_divers
                        return (
                          <button
                            key={c.IDligne_expedition_divers}
                            type="button"
                            // Switching carton mid-edit would silently drop the
                            // draft — the edit stays pinned to one carton.
                            disabled={editingContent && !active}
                            title={editingContent && !active ? "Terminez la saisie du carton d'abord" : undefined}
                            onClick={() => setCartonId(c.IDligne_expedition_divers)}
                            className={cn(
                              'w-full text-left p-2.5 rounded-lg border bg-card shadow-sm transition-colors',
                              active ? 'border-accent ring-1 ring-accent' : 'border-border/60 hover:border-accent/40',
                              editingContent && !active && 'opacity-50 cursor-not-allowed hover:border-border/60',
                            )}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <Package className="h-4 w-4 text-amber-600 flex-shrink-0" />
                              <span className="text-sm font-medium truncate">{c.detail_ligne || '—'}</span>
                            </span>
                            <span className="block mt-1 ml-6 text-[11px] text-muted-foreground tabular-nums">
                              {c.items.length} article{c.items.length > 1 ? 's' : ''} · {fmtNum(cartonTotal(c), 1)}
                            </span>
                          </button>
                        )
                      })}
                      {!readOnly && !editingContent && (
                        <Button
                          variant="ghost" size="sm"
                          onClick={() => addCartonMut.mutate(`CARTON ${cartonCount + 1}`)}
                          disabled={addCartonMut.isPending}
                          className="w-full text-muted-foreground hover:text-accent hover:bg-accent/5 border border-dashed border-border/60 hover:border-accent/40"
                        >
                          <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter un carton
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col rounded-lg border border-border/60 bg-card shadow-sm overflow-hidden">
                    {selectedCarton ? (
                      <>
                        <div className="flex-shrink-0 px-3 py-2 border-b border-border/60 bg-zinc-200/50 flex items-center gap-2">
                          <Package className="h-4 w-4 text-amber-600 flex-shrink-0" />
                          <input
                            key={selectedCarton.IDligne_expedition_divers}
                            type="text"
                            defaultValue={selectedCarton.detail_ligne}
                            disabled={readOnly}
                            onBlur={(e) => {
                              const v = e.target.value
                              if (readOnly || v === selectedCarton.detail_ligne) return
                              renameCartonMut.mutate({ id: selectedCarton.IDligne_expedition_divers, detail_ligne: v })
                            }}
                            className={cn('flex-1 min-w-0 h-7 px-2 text-sm font-medium rounded-md border border-transparent bg-transparent hover:border-input focus:border-input focus:bg-white focus:outline-none focus:ring-2 focus:ring-ring', readOnly && 'hover:border-transparent')}
                          />
                          {!readOnly && (editingContent ? (
                            <>
                              <Button variant="outline" size="sm" className="h-7 flex-shrink-0"
                                onClick={cancelEditContent} disabled={saveContenuMut.isPending}>
                                <X className="h-3.5 w-3.5 mr-1.5" />Annuler
                              </Button>
                              <span className="inline-flex flex-shrink-0" title={depasseStock ? 'Stock insuffisant sur un article : entrez d’abord le stock' : undefined}>
                                <Button size="sm" className="h-7"
                                  onClick={saveContent} disabled={!contentDirty || depasseStock || saveContenuMut.isPending}>
                                  {saveContenuMut.isPending
                                    ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                    : <Save className="h-3.5 w-3.5 mr-1.5" />}
                                  Enregistrer
                                </Button>
                              </span>
                            </>
                          ) : (
                            <>
                              <Button variant="gold" size="sm" className="h-7 flex-shrink-0" onClick={startEditContent}>
                                <Pencil className="h-3.5 w-3.5 mr-1.5" />Modifier le contenu
                              </Button>
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive hover:text-destructive flex-shrink-0"
                                title="Supprimer le carton" onClick={() => setDeleteCarton(selectedCarton)}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          ))}
                        </div>

                        {editingContent && (
                          <div className="flex-shrink-0 px-2.5 py-2 border-b border-border/60 bg-zinc-100/80 flex items-center gap-2">
                            <div className="relative flex-1 min-w-0">
                              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                              <input
                                type="text"
                                value={contentFilter}
                                onChange={(e) => setContentFilter(e.target.value)}
                                placeholder="Filtrer les articles de la commande"
                                className="h-7 w-full pl-8 pr-2 text-xs rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
                              />
                            </div>
                            <Button variant="outline" size="sm" className="h-7 flex-shrink-0" onClick={fillRemaining}
                              title="Reporter, sur chaque article affiché, ce qu'il reste à expédier">
                              Remplir
                            </Button>
                          </div>
                        )}

                        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-transparent">
                          {editingContent ? (
                            <table className="w-full text-xs">
                              <thead className="bg-zinc-200 border-b border-border/60 sticky top-0 z-10">
                                <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                                  <th className="px-2.5 py-2 font-semibold text-left w-full">Référence</th>
                                  <th className="px-2.5 py-2 font-semibold text-left whitespace-nowrap">Variation 1</th>
                                  <th className="px-2.5 py-2 font-semibold text-left whitespace-nowrap">Variation 2</th>
                                  <th className="px-2 py-2 font-semibold text-right" title="Quantité commandée">Cmdé</th>
                                  {/* ⚠️ "Reste", not "Cmdé", is the number that fills the line.
                                      Measured on the live base: 1 443 of 1 770 divers order-line
                                      combos (81.5 %) are already shipped in part or in full, so
                                      filling from the ordered quantity would double-ship the
                                      majority of lines. Cmdé stays as context — never make it
                                      clickable. */}
                                  <th className="px-2 py-2 font-semibold text-right" title="Reste à expédier une fois ce carton enregistré">Reste</th>
                                  <th className="px-2 py-2 font-semibold text-right" title="Stock disponible une fois ce carton enregistré">Stock</th>
                                  <th className="px-2.5 py-2 font-semibold text-right whitespace-nowrap">Dans ce carton</th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredRows.length === 0 && (
                                  <tr><td colSpan={7} className="px-2.5 py-6 text-center text-muted-foreground italic">
                                    {contentRows.length === 0 ? 'Aucun article divers sur cette commande' : 'Aucun article ne correspond au filtre'}
                                  </td></tr>
                                )}
                                {filteredRows.map((r) => {
                                  const reste = resteOf(r)   // ceiling for this carton, fixed
                                  const qty = qtyOf(r)
                                  // Reste and Stock are shown as they WILL BE once this carton is
                                  // saved, so both count down live as the quantity is typed —
                                  // "what is still owed" and "what is still on the shelf".
                                  const resteApres = round2q(reste - qty)
                                  // ⚠️ The stored stock already has this carton's current content
                                  // taken off it (shipping decrements `stock_divers` at write
                                  // time). So the baseline is stock + current — empty the carton
                                  // first, then take off what is typed. Comparing the typed
                                  // quantity against the raw stored stock, as this did before,
                                  // flagged an UNCHANGED row as over-stock the moment the article
                                  // was the last of its kind: 5 in the carton, stock reads 0, and
                                  // re-saving the same 5 lit every input amber.
                                  const stockBase = stockBaseOf(r)
                                  const stockApres = stockBase === null ? null : round2q(stockBase - qty)
                                  // Stock BLOCKS since 2026-11-27 (it was a warning while `stock_divers`
                                  // covered few articles): the row turns red and « Enregistrer » is
                                  // greyed. Reste stays a warning — shipping more than ordered is allowed.
                                  const overStock = stockApres !== null && stockApres < 0
                                  const overReste = !r.horsCommande && resteApres < 0
                                  return (
                                    <tr key={r.key} className={cn(
                                      'border-b border-border/40 last:border-0',
                                      qty > 0 ? 'bg-accent/[0.06]' : 'hover:bg-accent/5',
                                    )}>
                                      <td className="px-2.5 py-1.5 truncate font-medium" title={r.ref_designation}>
                                        {r.ref_designation || `Réf #${r.IDref_divers}`}
                                        {r.horsCommande && (
                                          <span className="ml-1.5 text-[10px] font-normal text-muted-foreground italic">hors commande</span>
                                        )}
                                      </td>
                                      <td className="px-2.5 py-1.5 whitespace-nowrap">{r.variation1_label || '—'}</td>
                                      <td className="px-2.5 py-1.5 whitespace-nowrap">{r.variation2_label || '—'}</td>
                                      <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">
                                        {r.commandee > 0 ? fmtNum(r.commandee, 1) : '—'}
                                      </td>
                                      <td
                                        className="px-2 py-1.5 text-right tabular-nums"
                                        // Explains the gap when Reste < Cmdé — otherwise nothing
                                        // on the row says where the missing quantity went.
                                        title={!r.horsCommande && r.ailleurs > 0
                                          ? `Déjà expédié ailleurs : ${fmtNum(r.ailleurs, 1)}` : undefined}
                                      >
                                        {r.horsCommande ? (
                                          <span className="text-muted-foreground">—</span>
                                        ) : resteApres > 0 ? (
                                          // Clickable only while something is still owed. It fills
                                          // to the CEILING, not to the displayed figure — which is
                                          // the same thing, since the display is the ceiling minus
                                          // what is already typed.
                                          <button
                                            type="button"
                                            onClick={() => setDraftQty((p) => ({ ...p, [r.key]: String(Math.min(reste, stockBase ?? Infinity)) }))}
                                            className="rounded px-1 -mx-1 text-accent hover:bg-accent/10 transition-colors"
                                            title="Mettre tout le reste dans ce carton"
                                          >
                                            {fmtNum(resteApres, 1)}
                                          </button>
                                        ) : (
                                          <span className={cn(overReste ? 'text-amber-700 font-medium' : 'text-muted-foreground')}>
                                            {fmtNum(resteApres, 1)}
                                          </span>
                                        )}
                                      </td>
                                      <td className={cn('px-2 py-1.5 text-right tabular-nums',
                                        overStock ? 'text-destructive font-medium' : 'text-muted-foreground')}>
                                        {stockApres !== null ? fmtNum(stockApres, 1) : '—'}
                                      </td>
                                      <td className="px-2.5 py-1.5 text-right">
                                        <input
                                          type="text"
                                          inputMode="decimal"
                                          value={draftQty[r.key] ?? ''}
                                          // No placeholder: `0` is a LEGAL value here (it takes the
                                          // article out of the carton), so a greyed-out "0" is
                                          // indistinguishable from a typed one. An empty cell must
                                          // look empty.
                                          // Select-on-focus is the grid convention for quantity
                                          // cells — click a filled cell and typing REPLACES it,
                                          // instead of appending ("5" + "4" → "54").
                                          onFocus={(e) => e.currentTarget.select()}
                                          onChange={(e) => setDraftQty((p) => ({ ...p, [r.key]: e.target.value }))}
                                          title={overStock ? `Stock insuffisant : il manque ${fmtNum(-stockApres!, 1)}`
                                            : overReste ? `Dépasse le reste à expédier de ${fmtNum(-resteApres, 1)}` : undefined}
                                          className={cn(
                                            'h-7 w-24 px-1.5 text-xs text-right tabular-nums rounded-md border bg-white focus:outline-none focus:ring-2 focus:ring-ring',
                                            overStock ? 'border-destructive text-destructive' : overReste ? 'border-amber-500 text-amber-800' : 'border-input',
                                          )}
                                        />
                                      </td>
                                    </tr>
                                  )
                                })}
                              </tbody>
                            </table>
                          ) : (
                            <table className="w-full text-xs">
                              <thead className="bg-zinc-200 border-b border-border/60 sticky top-0 z-10">
                                <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                                  <th className="px-2.5 py-2 font-semibold text-left w-full">Référence</th>
                                  <th className="px-2.5 py-2 font-semibold text-left whitespace-nowrap">Variation 1</th>
                                  <th className="px-2.5 py-2 font-semibold text-left whitespace-nowrap">Variation 2</th>
                                  <th className="px-2.5 py-2 font-semibold text-right">Quantité</th>
                                  <th className="px-2.5 py-2 font-semibold text-right">Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                {/* No call-to-action here: the strip directly above already
                                    carries "Modifier le contenu" at all times, so an empty
                                    carton needs the message and nothing else (§7.1's centred
                                    empty-state button is for lists whose only entry point it is). */}
                                {selectedCarton.items.length === 0 && (
                                  <tr><td colSpan={5} className="px-2.5 py-8 text-center text-muted-foreground italic">
                                    Aucun article dans ce carton
                                  </td></tr>
                                )}
                                {selectedCarton.items.map((it) => (
                                  <tr key={it.IDref_divers_expedie} className="border-b border-border/40 last:border-0 hover:bg-accent/5">
                                    <td className="px-2.5 py-1.5 truncate font-medium" title={it.ref_designation}>
                                      {it.designation.trim() || it.ref_designation || `Réf #${it.IDref_divers}`}
                                    </td>
                                    <td className="px-2.5 py-1.5 whitespace-nowrap">{it.variation1_label || '—'}</td>
                                    <td className="px-2.5 py-1.5 whitespace-nowrap">{it.variation2_label || '—'}</td>
                                    <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtNum(it.quantite, 1)}</td>
                                    <td className="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap">{fmtNum(it.quantite * it.prix, 2)} €</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2">
                        <Package className="h-10 w-10 opacity-40" />
                        <p className="text-sm">Aucun carton — ajoutez-en un pour commencer</p>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Footer strip */}
              <div className="flex-shrink-0 flex items-center gap-3 rounded-b-lg border-t border-border/60 bg-zinc-200 px-4 py-3">
                {error ? (
                  <div className="flex items-center gap-2 text-sm text-destructive min-w-0">
                    <AlertCircle className="h-4 w-4 flex-shrink-0" /><span className="truncate">{error}</span>
                  </div>
                ) : (
                  // Quantities only — no money. This dialog packs cartons; the
                  // value of what is in them belongs to the facture.
                  <span className="text-xs text-muted-foreground tabular-nums truncate">
                    {editingContent
                      ? `Carton en cours : ${fmtNum(draftTotalQty, 1)}`
                      : `${cartonCount} carton${cartonCount > 1 ? 's' : ''}`}
                  </span>
                )}
                <div className="ml-auto flex items-center gap-2">
                  <Button variant="outline" size="sm" onClick={requestClose}>Fermer</Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteCarton !== null}
        title="Supprimer le carton"
        description="Le carton et tous ses articles seront supprimés, et les quantités remises en stock."
        confirmLabel="Supprimer"
        isPending={deleteCartonMut.isPending}
        onCancel={() => setDeleteCarton(null)}
        onConfirm={() => { if (deleteCarton) deleteCartonMut.mutate(deleteCarton.IDligne_expedition_divers) }}
      />

      <ConfirmDialog
        open={confirmDiscard}
        title="Abandonner la saisie"
        description="Les quantités saisies dans ce carton n'ont pas été enregistrées et seront perdues."
        confirmLabel="Abandonner"
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => { setConfirmDiscard(false); cancelEditContent(); onClose() }}
      />
    </>
  )
}

/** One-field edit modal for a roll's free-text observations (the blue
 *  banner). The red défaut report stays read-only here — it belongs to
 *  the quality workflow (sst reception / Qualité). */
function EditRollObsDialog({
  roll, kind, isPending, onCancel, onSave,
}: {
  roll: RollLite
  kind: 'ecru' | 'fini'
  isPending: boolean
  onCancel: () => void
  onSave: (observations: string) => void
}) {
  const [observations, setObservations] = useState(roll.observations ?? '')
  const dirty = (observations ?? '') !== (roll.observations ?? '')
  const Icon = kind === 'fini' ? FiniRollIcon : TmRollIcon
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !isPending) onCancel() }}>
      <DialogContent className="max-w-lg" onClose={onCancel}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon className="h-6 w-6 text-accent" />
            {kind === 'fini' ? 'Rouleau fini' : 'Rouleau écru'} · {roll.numero || `#${roll.id}`}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-1">
          <label className="text-xs font-medium text-blue-700 flex items-center gap-1.5">
            <MessageSquare className="h-3.5 w-3.5" />
            Observations
          </label>
          <textarea
            value={observations}
            onChange={(e) => setObservations(e.target.value)}
            rows={4}
            autoFocus
            className="w-full rounded-md border border-blue-300 bg-blue-50/40 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 resize-y"
          />
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onCancel} disabled={isPending}>Annuler</Button>
          <Button onClick={() => onSave(observations)} disabled={!dirty || isPending}>
            {isPending ? 'Enregistrement...' : 'Enregistrer'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Ennoblissement: the pieces of one dyer order ───────
// Click an Ennoblissement order row → every piece of that dyer line in ONE table (Vincent 2026-10-30):
// still at the dyer (tick = reserved to this line, untick = released; Shift+click ranges, mps_designer
// §44; header box = all / none), held elsewhere, or back as fini (roll, état, who it is reserved to —
// changed in the Affectation tab). Nothing moves before « Enregistrer ».

interface ReservationPiece { kind: 'ligne' | 'autre' | 'don' | 'stock'; label: string }
interface FiniDePiece {
  id: number
  numero: string | null
  poids: number
  metrage: number
  etat_label: string | null
  expedie: boolean
  localisation: string
  reservation: ReservationPiece
  observations: string | null
  defauts: string | null
  second_choix: boolean
}
interface PieceEnno {
  id: number
  numero: string | null
  poids: number
  metrage: number
  localisation: string
  situation: 'chez_ennoblisseur' | 'recue'
  modifiable: boolean
  reservation: ReservationPiece | null
  observations: string | null
  defauts: string | null
  second_choix: boolean
  finis: FiniDePiece[]
}
interface EnnoRollsPayload {
  unite_label: string
  dim: 'metrage' | 'poids'
  target_qty: number
  rendement: number
  sst_nom: string | null
  reserved: number
  pieces: PieceEnno[]
}

/** Who a piece is for: this line in gold, another order in sky, a donation in amber, stock neutral. */
function ReservationChip({ r }: { r: ReservationPiece }) {
  return (
    <span className={cn('inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-[10px] font-medium truncate',
      r.kind === 'ligne' ? 'bg-accent/15 text-amber-800 border-accent/40'
        : r.kind === 'autre' ? 'bg-sky-500/10 text-sky-700 border-sky-500/25'
          : r.kind === 'don' ? 'bg-amber-500/10 text-amber-800 border-amber-500/30'
            : 'bg-zinc-100 text-zinc-700 border-zinc-300')}
      title={r.label}>
      {r.label}
    </span>
  )
}

/** A tick box drawn by hand: the row click owns the state (never preventDefault on a controlled checkbox, #1207). */

function EnnoblissementAffectationDialog({
  commandeId, ligneId, row, onClose, onSuccess,
}: {
  commandeId: number
  ligneId: number
  row: SupplyEnnoRow
  onClose: () => void
  onSuccess: () => void
}) {
  const queryClient = useQueryClient()
  const sstLineId = row.id
  const queryKey = ['commande-client-enno-rolls', commandeId, ligneId, sstLineId]
  const base = `/commandes-client/${commandeId}/lignes/${ligneId}/supply/ennoblissement/${sstLineId}/rolls`
  const { data, isLoading, isError } = useQuery<EnnoRollsPayload>({ queryKey, queryFn: () => apiFetch(base) })

  const pieces = data?.pieces ?? []
  const modifiables = useMemo(() => pieces.filter((x) => x.modifiable), [pieces])
  // Métrage and État only mean something once a piece is back as fini (a tombé de métier has neither,
  // Vincent 2026-10-30): shown as soon as one row needs them, blank on the tombé de métier rows.
  const avecFini = pieces.some((x) => x.finis.length > 0)
  const avecMetrage = avecFini || pieces.some((x) => x.metrage > 0)
  // What the line holds on the server, then the ticks the person is making.
  const initial = useMemo(() => new Set(modifiables.filter((x) => x.reservation?.kind === 'ligne').map((x) => x.id)), [modifiables])
  const [coches, setCoches] = useState<Set<number> | null>(null)
  const sel = coches ?? initial
  const ancreRef = useRef<number | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)

  const cocher = (id: number, shiftKey: boolean) => {
    const ids = modifiables.map((x) => x.id)
    const ancre = ancreRef.current
    const next = new Set(sel)
    if (shiftKey && ancre !== null && ancre !== id && ids.includes(ancre)) {
      const [a, b] = [ids.indexOf(ancre), ids.indexOf(id)].sort((x, y) => x - y)
      const retirer = sel.has(id)
      for (let i = a; i <= b; i++) { if (retirer) next.delete(ids[i]); else next.add(ids[i]) }
    } else {
      if (next.has(id)) next.delete(id); else next.add(id)
      ancreRef.current = id
    }
    setCoches(next)
  }
  const tout = sel.size > 0 && sel.size === modifiables.length
  const basculerTout = () => {
    setCoches(tout ? new Set() : new Set(modifiables.map((x) => x.id)))
    ancreRef.current = tout ? null : (modifiables.at(-1)?.id ?? null)
  }

  const reserver = [...sel].filter((id) => !initial.has(id))
  const liberer = [...initial].filter((id) => !sel.has(id))
  const change = reserver.length + liberer.length > 0

  const mut = useMutation({
    mutationFn: () => apiFetch<EnnoRollsPayload>(base, { method: 'PUT', body: JSON.stringify({ reserver, liberer }) }),
    onSuccess: (payload) => {
      setErreur(null)
      queryClient.setQueryData(queryKey, payload)
      setCoches(null)
      ancreRef.current = null
      invalidateStockCaches(queryClient)
      onSuccess()
    },
    onError: (err: any) => {
      setErreur(err?.body?.message ?? 'L’enregistrement a échoué.')
      queryClient.invalidateQueries({ queryKey })
    },
  })

  // The gauge follows the ticks before saving: what the line would hold.
  const dim = data?.dim ?? 'metrage'
  const rendement = data?.rendement ?? 0
  const enUnite = (poids: number) => (dim === 'metrage' ? poids * rendement : poids)
  const projete = modifiables.filter((x) => sel.has(x.id)).reduce((acc, x) => acc + enUnite(x.poids), 0)
    + pieces.filter((x) => !x.modifiable && x.situation === 'chez_ennoblisseur' && x.reservation?.kind === 'ligne').reduce((acc, x) => acc + enUnite(x.poids), 0)
  const target = data?.target_qty ?? 0
  const uniteLabel = data?.unite_label ?? 'Ml'
  const sstNom = data?.sst_nom ?? row.sous_traitant_nom ?? '—'

  const notes = (obs: string | null, defauts: string | null, secondChoix: boolean) => (
    <span className="inline-flex items-center gap-1">
      <RollObservationsIcon text={obs} />
      {(defauts || secondChoix) && <RollDefautsIcon text={defauts} secondChoix={secondChoix} />}
    </span>
  )

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !mut.isPending) onClose() }}>
      <DialogContent className="max-w-5xl w-[94vw] h-[85vh] p-0 border-0 bg-primary overflow-hidden flex flex-col">
        <BandeauDialog
          icon={Droplets}
          titre={`Pièces de la commande N°${row.commande_id} — ${sstNom}`}
          sousTitre={`Commande du ${fmtSupplyDate(row.date_commande)} · cochez les pièces encore chez l’ennoblisseur pour les réserver à la ligne · Maj+clic pour une plage`}
          disabled={mut.isPending}
          onClose={onClose}
        />

        <div className="flex-1 min-h-0 bg-zinc-100 p-4 flex flex-col">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-lg border border-border/60 bg-card shadow-sm scrollbar-transparent">
          {isLoading ? (
            <div className="p-3 space-y-2">{[1, 2, 3, 4].map((i) => <div key={i} className="h-8 bg-muted animate-pulse rounded" />)}</div>
          ) : isError ? (
            <div className="flex flex-col items-center justify-center py-8 text-destructive">
              <AlertCircle className="h-6 w-6 mb-2" /><p className="text-sm">Erreur de chargement</p>
            </div>
          ) : pieces.length === 0 ? (
            <p className="text-xs text-muted-foreground italic text-center py-8">Aucune pièce sur cette commande.</p>
          ) : (
            <table className="w-full text-xs" style={{ tableLayout: 'fixed' }}>
              <colgroup>
                {/* Pièce, Poids and Métrage held together on the left (Vincent 2026-10-30) */}
                <col style={{ width: '40px' }} />
                <col style={{ width: '150px' }} />
                <col style={{ width: '80px' }} />
                {avecMetrage && <col style={{ width: '86px' }} />}
                <col style={{ width: '110px' }} />
                {avecFini && <col style={{ width: '110px' }} />}
                <col />
                <col style={{ width: '64px' }} />
              </colgroup>
              <thead className="bg-zinc-200 border-b border-border/60 sticky top-0 z-10">
                <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-2.5 py-2 text-center">
                    {modifiables.length > 0 && (
                      <button type="button" role="checkbox" aria-checked={tout} onClick={basculerTout} disabled={mut.isPending}
                        title={tout ? 'Tout retirer' : 'Tout réserver'} className="inline-flex align-middle cursor-pointer">
                        <CaseACocher etat={tout ? 'oui' : sel.size > 0 ? 'partiel' : 'non'} />
                      </button>
                    )}
                  </th>
                  <th className="px-2.5 py-2 text-left font-semibold">Pièce</th>
                  <th className="px-2.5 py-2 text-right font-semibold">Poids</th>
                  {avecMetrage && <th className="px-2.5 py-2 text-right font-semibold">Métrage</th>}
                  <th className="pl-5 pr-2.5 py-2 text-left font-semibold">Localisation</th>
                  {avecFini && <th className="px-2.5 py-2 text-left font-semibold">État</th>}
                  <th className="px-2.5 py-2 text-left font-semibold">Réservé à</th>
                  <th className="px-2.5 py-2" />
                </tr>
              </thead>
              <tbody>
                {pieces.flatMap((x) => {
                  const coche = sel.has(x.id)
                  if (x.situation === 'chez_ennoblisseur' || x.finis.length === 0) {
                    const resa: ReservationPiece | null = x.modifiable
                      ? (coche ? { kind: 'ligne', label: 'Cette ligne' } : { kind: 'stock', label: 'Stock' })
                      : x.reservation
                    return [(
                      <tr key={`e${x.id}`}
                        onClick={x.modifiable && !mut.isPending ? (e) => cocher(x.id, e.shiftKey) : undefined}
                        className={cn('border-b border-border/40 last:border-0 select-none',
                          x.modifiable ? 'cursor-pointer' : 'text-muted-foreground',
                          x.modifiable && (coche ? 'bg-accent/10' : 'hover:bg-accent/5'))}>
                        <td className="px-2.5 py-1.5 text-center">{x.modifiable && <CaseACocher etat={coche ? 'oui' : 'non'} />}</td>
                        <td className="px-2.5 py-1.5">
                          <span className="inline-flex items-center gap-2 font-medium tabular-nums text-foreground">
                            <span title="Tombé de métier" className="inline-flex"><TmRollIcon className="h-4 w-4 text-muted-foreground" /></span>
                            {x.numero ?? '—'}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtNum(x.poids, 1)} kg</td>
                        {avecMetrage && <td className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">{x.metrage > 0 ? `${fmtNum(x.metrage, 1)} Ml` : ''}</td>}
                        <td className="pl-5 pr-2.5 py-1.5 truncate" title={x.localisation}>{x.localisation}</td>
                        {avecFini && <td className="px-2.5 py-1.5" />}
                        <td className="px-2.5 py-1.5">{resa && <ReservationChip r={resa} />}</td>
                        <td className="px-2.5 py-1.5 text-right">{notes(x.observations, x.defauts, x.second_choix)}</td>
                      </tr>
                    )]
                  }
                  return x.finis.map((f, i) => (
                    <tr key={`f${x.id}-${f.id}`} className="border-b border-border/40 last:border-0">
                      <td className="px-2.5 py-1.5" />
                      <td className="px-2.5 py-1.5">
                        <span className="inline-flex items-center gap-2 font-medium tabular-nums">
                          <span title="Fini" className="inline-flex"><FiniRollIcon className="h-4 w-4 text-green-700" /></span>
                          {i === 0 ? (x.numero ?? '—') : null}
                          {/* the roll's own number only when the dyer cut or joined pieces */}
                          {f.numero && f.numero !== x.numero && (
                            <span className="text-[11px] font-normal text-muted-foreground" title="Numéro du rouleau fini">{f.numero}</span>
                          )}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtNum(f.poids || (i === 0 ? x.poids : 0), 1)} kg</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtNum(f.metrage, 1)} Ml</td>
                      <td className="pl-5 pr-2.5 py-1.5 truncate" title={f.localisation}>{f.localisation}</td>
                      <td className="px-2.5 py-1.5">{!f.expedie && f.etat_label ? <EtatPill libelle={f.etat_label} /> : null}</td>
                      <td className="px-2.5 py-1.5"><ReservationChip r={f.reservation} /></td>
                      <td className="px-2.5 py-1.5 text-right">{notes(f.observations, f.defauts, f.second_choix)}</td>
                    </tr>
                  ))
                })}
              </tbody>
            </table>
          )}
        </div>

        </div>

        <div className="flex-shrink-0 rounded-b-lg border-t border-border/60 bg-zinc-200 px-4 py-3">
          {erreur && (
            <p className="mb-2 flex items-center gap-1.5 text-xs text-destructive min-w-0">
              <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" /><span className="truncate">{erreur}</span>
            </p>
          )}
          <div className="flex items-center gap-3">
          <AffecteGauge projected={projete} target={target} uniteLabel={uniteLabel} libelle="réservé à la ligne" />
          {change && (
            <p className="flex-shrink-0 text-xs text-muted-foreground">
              {[reserver.length > 0 && `${reserver.length} à réserver`, liberer.length > 0 && `${liberer.length} à libérer`].filter(Boolean).join(' · ')}
            </p>
          )}
          <div className="flex-shrink-0 flex items-center gap-2">
            <Button variant="outline" onClick={onClose} disabled={mut.isPending}>Fermer</Button>
            <Button onClick={() => mut.mutate()} disabled={!change || mut.isPending}>
              {mut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
              Enregistrer
            </Button>
          </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ── Tricotage: the reservations of a knitting order, read only ──
// Click a knitting order that knits OUR yarn (Vincent 2026-11-13): who it knits for — each client line
// holding a share, what it received, what is still to come, the stock — the same table as the order's
// « Réservations » tab on Sous-traitants › Tricotage, this line's row standing out. Nothing is set
// here: a line's share is the yarn it holds in the order (« Réserver du fil », lot « en tricotage »).
// §18.D banded dialog.

/** What a choice takes on an order knitting our yarn (API PUT …/affectation with `apercu`). */
interface PartTricotApercu {
  /** the line's share before / after, écru kg */
  de: number
  a: number
  /** écru kg the order still brings that no client line holds */
  pour_stock: number
  /** the most the line may hold of the order: its share + what it still has to knit, + 10 % */
  max: number
  /** écru kg the line still has to knit, its share of this order counted */
  besoin: number
  fil: { fil: string; lot: string; kg: number }[]
  liberes: { fil: string; lot: string; kg: number }[]
  /** the yarn the order still holds, lot by lot (what it has left to knit) */
  fil_commande?: { fil: string; lot: string; kg: number }[]
  arbitrage: {
    libre: number
    kg: number
    effets: { commande: number; lignes: { ligne_id?: number; client_nom: string | null; commande_numero: number | null; article: string | null; delai: string | null; perd: number }[] }[]
  } | null
}

// Click a « Commandes tricoteur » row → « Réservation — Commande N° … », in the look of the order's
// launch (Vincent 2026-11-26: one screen to see what a knitting order knits for, whether it is being
// made or already exists): the « Poids à tricoter » card on the left (CartePoids, shared with
// CreateTricotageOrderDialog), the yarn on the right. Before: three choice buttons and a bar, a second
// way to read the same thing.
// What differs from a launch: the order's total is GIVEN (it was sent, TRM has its OF), so the two
// fields are one decision: what the line takes leaves the stock part, and back. An existing order is
// never made bigger from here (quantity, TRM mirror, OF, price band, délai already given).

const kgSaisie = (x: number) => (x > 0.005 ? String(Math.round(x * 100) / 100).replace('.', ',') : '')
const kgLu = (s: string) => {
  const v = parseFloat(s.replace(',', '.'))
  return Number.isFinite(v) ? Math.max(0, v) : 0
}

/** The two linked fields of an existing order's card: « Pour cette ligne » and « Pour le stock » share
 *  `plafond` (what the line holds + what the order still knits for the stock). The field being typed
 *  stays as typed, the other one follows. */
function usePartEtStock(plafond: number) {
  const [saisie, setSaisie] = useState<{ champ: 'ligne' | 'stock'; texte: string; touche: boolean } | null>(null)
  const tape = kgLu(saisie?.texte ?? '')
  const part = saisie?.champ === 'stock' ? Math.max(0, Math.round((plafond - tape) * 100) / 100) : tape
  const stock = Math.max(0, Math.round((plafond - part) * 100) / 100)
  return {
    /** the opening value was set */
    pose: saisie !== null,
    /** the person typed something */
    touche: saisie?.touche ?? false,
    part,
    stock,
    ligneStr: saisie?.champ === 'ligne' ? saisie.texte : kgSaisie(part),
    stockStr: saisie?.champ === 'stock' ? saisie.texte : kgSaisie(stock),
    saisirLigne: (texte: string) => setSaisie({ champ: 'ligne', texte, touche: true }),
    saisirStock: (texte: string) => setSaisie({ champ: 'stock', texte, touche: true }),
    poser: (kg: number) => setSaisie({ champ: 'ligne', texte: kgSaisie(kg), touche: false }),
  }
}

/** The window of an existing knitting order, drawn like its launch: navy band, the card on the left,
 *  the yarn on the right (one narrow column when there is nothing to show there), the client line's
 *  gauge in the footer. */
function FenetreCommandeTricot({
  row, busy, onClose, etat, large, gauche, droite, error, raison, raisonVisible, raisonRouge, jauge, canSubmit, onSubmit,
}: {
  row: SupplyTricoRow
  busy: boolean
  onClose: () => void
  etat?: 'chargement' | 'erreur' | null
  /** two columns (an order knitting our yarn) */
  large: boolean
  gauche: ReactNode
  droite?: ReactNode
  error: string | null
  /** why « Enregistrer » is greyed: on its hover, and printed above it when `raisonVisible` */
  raison: string | null
  raisonVisible?: boolean
  raisonRouge?: boolean
  jauge: ReactNode
  canSubmit: boolean
  onSubmit: () => void
}) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className={cn(
        'p-0 border-0 bg-primary overflow-hidden max-h-[90dvh] flex flex-col',
        large ? 'max-w-4xl w-[94vw]' : 'max-w-lg',
      )}>
        <BandeauDialog
          icon={KnitIcon}
          titre={`Réservation — Commande N° ${row.commande_id}`}
          sousTitre={<>{row.sous_traitant_nom || 'Tricoteur'} · {fmtSupplyDate(row.date_commande)} · {fmtNum(Number(row.quantite) || 0, 1)} kg</>}
          disabled={busy}
          onClose={onClose}
        />

        <div className="flex-1 min-h-0 overflow-y-auto bg-zinc-100 p-4 scrollbar-transparent">
          {etat === 'chargement' && <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>}
          {etat === 'erreur' && (
            <div className="flex flex-col items-center justify-center py-8 text-destructive">
              <AlertCircle className="h-6 w-6 mb-2" />
              <p className="text-sm">Erreur de chargement</p>
            </div>
          )}
          {!etat && (
            <div className={cn('grid grid-cols-1 gap-4 items-start', large && 'md:grid-cols-[300px,1fr]')}>
              {gauche}
              {large && <div className="min-w-0 space-y-4">{droite}</div>}
            </div>
          )}
        </div>

        <div className="flex-shrink-0 rounded-b-lg border-t border-border/60 bg-zinc-200 px-4 py-3">
          {!!error && (
            <div className="mb-2 flex items-start gap-1.5 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" /><span className="break-words">{error}</span>
            </div>
          )}
          {!error && raison && raisonVisible && (
            <p className={cn('mb-2 text-right text-[11px]', raisonRouge ? 'text-destructive' : 'text-muted-foreground')}>{raison}</p>
          )}
          <div className="flex items-center gap-3">
            {jauge}
            <div className="flex gap-2 flex-shrink-0">
              <Button variant="outline" onClick={onClose} disabled={busy}>Annuler</Button>
              {/* the span carries the reason: a disabled button shows no tooltip */}
              <span title={raison ?? undefined}>
                <Button onClick={onSubmit} disabled={!canSubmit}>
                  {busy
                    ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Enregistrement…</>
                    : <><Save className="h-3.5 w-3.5 mr-1.5" />Enregistrer</>}
                </Button>
              </span>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** A share's row of the card: « Pour REF - coloris », with the client when it is another one. */
const partDAutreLigne = (a: SupplyTricoRow['autres_reservations'][number], clientNom?: string) => ({
  label: `Pour ${a.article || `la commande ${a.commande_numero ?? ''}`.trim()}${a.client_nom && a.client_nom !== clientNom ? ` · ${a.client_nom}` : ''}`,
  titre: [a.client_nom, a.commande_numero ? `N° ${a.commande_numero}` : ''].filter(Boolean).join(' · ') || undefined,
})

// An order knitting OUR yarn (LIVA #1398): the line's share IS the yarn it holds in the order (API
// lib/parts-tricotage.ts), so the window says which yarn follows, and which yarn the line kept in stock
// for the same écru goes back free. The server computes it (`apercu`), nothing is worked out here.
function PartTricotageDialog({
  commandeId, ligneId, row, clientNom, reserved, target, dim, uniteLabel, rendement, refLabel, onClose, onSuccess,
}: {
  commandeId: number
  ligneId: number
  row: SupplyTricoRow
  clientNom?: string
  articleLabel?: string | null
  reserved: number
  target: number
  dim: 'metrage' | 'poids'
  uniteLabel: string
  rendement: number
  refLabel?: string | null
  onClose: () => void
  onSuccess: () => void
}) {
  const url = `/commandes-client/${commandeId}/lignes/${ligneId}/supply/tricotage/${row.id}/affectation`
  const quantite = Number(row.quantite) || 0
  const autres = row.autres_reservations ?? []
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const apercu = (body: Record<string, unknown>) =>
    apiFetch<PartTricotApercu>(url, { method: 'PUT', body: JSON.stringify({ ...body, apercu: true }) })
  // What the order and the line are before any choice.
  const { data: base, isLoading, isError } = useQuery<PartTricotApercu>({
    queryKey: ['commande-client-part-tricot', commandeId, ligneId, row.id, 'base'],
    queryFn: () => apercu({ poids_affecte: Number(row.poids_affecte) || 0 }),
    staleTime: 0,
    gcTime: 0,
  })
  const de = base?.de ?? 0
  const pourStock = base?.pour_stock ?? 0
  const max = base?.max ?? 0
  // What the two fields share: the line's part + what the order still knits for the stock.
  const plafond = Math.round((de + pourStock) * 100) / 100
  const champs = usePartEtStock(plafond)

  // The opening value, once the order is read: the line's need (to the kilo above) when the order's
  // stock part holds it, else that whole stock part. Never, by default, a quantity that takes from
  // another client line. Nothing to take, or a share to adjust: what the line holds.
  useEffect(() => {
    if (!base || champs.pose) return
    const besoin = Math.ceil(base.besoin - 0.005)
    champs.poser(
      base.besoin > 0.005 && besoin <= base.pour_stock + 0.005 ? base.de + besoin
        : base.besoin > 0.005 && base.pour_stock > 0.005 && base.de + base.pour_stock <= base.max + 0.05 ? base.de + base.pour_stock
        : base.de,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, champs.pose])

  const value = champs.part
  const delta = Math.round((value - de) * 100) / 100
  const over = value > max + 0.05

  // What the choice takes is asked once the typing stops.
  const [demande, setDemande] = useState<number | null>(null)
  useEffect(() => {
    if (!base || !champs.pose) return
    const t = window.setTimeout(() => setDemande(value), champs.touche ? 350 : 0)
    return () => window.clearTimeout(t)
  }, [base, champs.pose, champs.touche, value])
  const aDemander = demande !== null && Math.abs(demande - de) > 0.005 && demande <= max + 0.05
  const { data: effet, error: refus, isFetching } = useQuery<PartTricotApercu>({
    queryKey: ['commande-client-part-tricot', commandeId, ligneId, row.id, demande],
    queryFn: () => apercu({ poids_affecte: demande ?? 0 }),
    enabled: aDemander,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const aJour = aDemander && demande === value && !isFetching
  const refusMessage = aDemander && demande === value && refus
    ? ((refus as { body?: { message?: string } })?.body?.message ?? 'Réservation impossible sur cette commande.')
    : null
  const vu = aJour && effet && !refusMessage ? effet : null

  const sansChangement = Math.abs(delta) <= 0.005
  const canSubmit = !busy && !!base && !over && !sansChangement && !!vu
  const pourquoiGrise = busy || !base ? null
    : over ? `Au plus ${fmtNum(max, 1)} kg : c'est ce que la ligne a encore à faire tricoter.`
    : sansChangement ? (de > 0 ? 'Déjà enregistré : changez la quantité.' : 'Saisissez une quantité.')
    : refusMessage
  const projected = dim === 'metrage' ? reserved + delta * rendement : reserved + delta

  // The other shares of the order. Beyond the stock part, another client line gives up some of its own
  // (the server says who: `arbitrage`, detailed on the right before anything is written).
  const perdu = new Map<number, number>()
  for (const l of (vu?.arbitrage?.effets ?? []).flatMap((e) => e.lignes)) {
    if (l.ligne_id) perdu.set(l.ligne_id, (perdu.get(l.ligne_id) ?? 0) + l.perd)
  }
  const parts: PartPoids[] = autres.map((a, i) => {
    const perd = a.ligne_id ? perdu.get(a.ligne_id) ?? 0 : 0
    return { cle: `a${i}`, ...partDAutreLigne(a, clientNom), kg: (Number(a.poids) || 0) - perd, perd }
  })
  // Pieces already delivered that no share holds (in stock, given, or reserved by hand to a line):
  // with them the rows add up to the order's total.
  const ailleurs = Math.round((quantite - plafond - autres.reduce((s, a) => s + (Number(a.poids) || 0), 0)) * 100) / 100
  if (base && ailleurs > 0.5) {
    parts.push({ cle: 'ailleurs', label: 'Déjà livré, hors de ces parts', kg: ailleurs, titre: 'Pièces de la commande déjà livrées : en stock, données ou réservées à la main' })
  }

  // The yarn the order still holds, one card per yarn.
  const filCommande = [...new Set((base?.fil_commande ?? []).map((x) => x.fil))].map((nom) => ({
    nom,
    lots: (base?.fil_commande ?? []).filter((x) => x.fil === nom).map((x) => ({ lot: x.lot, kg: x.kg, titre: 'Ce que la commande a encore à tricoter de ce lot' })),
  }))

  const handleSubmit = async () => {
    if (!canSubmit || !vu) return
    setError(null)
    setBusy(true)
    try {
      await apiFetch(url, {
        method: 'PUT',
        // The other lines' loss was shown right beside (`arbitrage`): saving validates it.
        body: JSON.stringify({ poids_affecte: value, arbitrage: !!vu.arbitrage }),
      })
      onSuccess()
      onClose()
    } catch (e) {
      setError((e as { body?: { message?: string } })?.body?.message ?? (e instanceof Error ? e.message : 'Erreur'))
    } finally {
      setBusy(false)
    }
  }

  const ligneFil = (x: { fil: string; lot: string; kg: number }, i: number) => (
    <li key={i} className="flex items-baseline gap-2 tabular-nums min-w-0">
      <span className="flex-1 min-w-0 truncate" title={x.fil}>{x.fil}</span>
      <span className="flex-shrink-0 text-muted-foreground">lot {x.lot || '—'}</span>
      <span className="w-16 flex-shrink-0 text-right font-semibold">{fmtNum(x.kg, 1)} kg</span>
    </li>
  )

  return (
    <FenetreCommandeTricot
      row={row}
      busy={busy}
      onClose={onClose}
      etat={isLoading ? 'chargement' : isError ? 'erreur' : !base || !champs.pose ? 'chargement' : null}
      large
      error={error}
      raison={pourquoiGrise}
      raisonVisible={!sansChangement}
      raisonRouge={!!refusMessage || over}
      canSubmit={canSubmit}
      onSubmit={handleSubmit}
      jauge={<AffecteGauge projected={projected} target={target} uniteLabel={uniteLabel} libelle="réservé pour la ligne" />}
      gauche={
        <CartePoids totalLabel="Total de la commande" total={quantite} parts={parts}>
          <div>
            <TricoWeightField
              label="Pour cette ligne"
              value={champs.ligneStr}
              onChange={champs.saisirLigne}
              disabled={busy}
              rendement={rendement}
              refLabel={refLabel}
              autoFocus
            />
            {over && (
              <div className="mt-1 flex items-baseline justify-between gap-2 text-[11px] tabular-nums text-destructive font-medium">
                <span>Maximum pour la ligne</span>
                <span>{fmtNum(Math.max(0, max), 1)} kg</span>
              </div>
            )}
          </div>
          <TricoWeightField
            label="Pour le stock"
            value={champs.stockStr}
            onChange={champs.saisirStock}
            disabled={busy || !(plafond > 0.005)}
            rendement={rendement}
            refLabel={refLabel}
          />
        </CartePoids>
      }
      droite={
        <>
          {filCommande.length > 0 && (
            <section className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold">Fil de la commande</h3>
              <LotsFilLecture fils={filCommande} />
            </section>
          )}

          {/* What the choice moves, in yarn: the share IS the yarn held in the order. */}
          {vu && (vu.fil.length > 0 || vu.liberes.length > 0) && (
            <div className="rounded-lg border-l-4 border-l-accent/70 border border-border/60 bg-card p-3 shadow-sm space-y-2.5 text-xs">
              {vu.fil.length > 0 && (
                <div>
                  <p className="font-medium text-muted-foreground">
                    {delta > 0 ? 'Fil de la commande réservé à la ligne' : 'Fil rendu au stock de la commande'}
                  </p>
                  <ul className="mt-1 space-y-1">{vu.fil.map(ligneFil)}</ul>
                </div>
              )}
              {vu.liberes.length > 0 && (
                <div>
                  <p className="font-medium text-muted-foreground">Fil en stock que la ligne n'a plus à tenir : il redevient libre</p>
                  <ul className="mt-1 space-y-1">{vu.liberes.map(ligneFil)}</ul>
                </div>
              )}
            </div>
          )}

          {/* Beyond the stock part: another client line of the order gives up some of its share.
              Shown before anything is written; saving validates it. */}
          {vu?.arbitrage && (
            <div className="rounded-lg border-l-4 border-l-accent/70 border border-border/60 bg-card p-3 shadow-sm text-xs">
              <p className="text-sm font-semibold">{fmtNum(vu.arbitrage.kg, 1)} kg repris à une autre ligne client</p>
              <ul className="mt-1.5 space-y-1">
                {vu.arbitrage.effets.flatMap((e) => e.lignes).map((l, i) => (
                  <li key={i} className="flex items-baseline gap-2 tabular-nums min-w-0">
                    <span className="flex-1 min-w-0 truncate">
                      <span className="font-medium">{l.client_nom || 'Client'}</span>
                      {l.commande_numero ? <span className="text-muted-foreground"> · N° {l.commande_numero}</span> : null}
                      {l.article ? <span> · {l.article}</span> : null}
                    </span>
                    <span className="flex-shrink-0 text-muted-foreground">{l.delai ? `prête le ${formatHfsqlDate(l.delai)}` : 'sans date'}</span>
                    <span className="w-20 flex-shrink-0 text-right font-semibold">perd {fmtNum(l.perd, 1)} kg</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      }
    />
  )
}

// The knitter BRINGS the yarn (an entry point of matter, Vincent 2026-11-13): the line's share is typed
// on the order (affectation_cmd_tricotage), kg of écru, nothing to say about yarn. The same card, one
// column. « Pour le stock » at 0 = the line takes everything the other lines leave, every piece to come
// included (« tout le reste », LIVA #1350, API lib/repartition-tricotage.ts).
function TricotageAffectationDialog({
  commandeId, ligneId, row, clientNom, reserved, target, dim, uniteLabel, rendement, refLabel, onClose, onSuccess,
}: {
  commandeId: number
  ligneId: number
  row: SupplyTricoRow
  clientNom?: string
  articleLabel?: string | null
  /** Combined affecté already on the line / commanded qty, in the line's dim. */
  reserved: number
  target: number
  dim: 'metrage' | 'poids'
  uniteLabel: string
  rendement: number
  refLabel?: string | null
  onClose: () => void
  onSuccess: () => void
}) {
  const current = Math.max(0, Number(row.poids_affecte) || 0)
  const quantite = Number(row.quantite) || 0
  const autres = row.autres_reservations ?? []
  // Another line on « tout le reste » gives way to what this one takes, but must keep something.
  const resteAutre = autres.find((a) => a.toute_commande) ?? null
  const exactesAutres = autres.filter((a) => !a.toute_commande).reduce((s, a) => s + (Number(a.poids) || 0), 0)
  const resteDispo = Math.max(0, Math.round((quantite - exactesAutres) * 100) / 100)
  const plafond = Math.max(0, Math.round((resteDispo - (resteAutre ? 0.01 : 0)) * 100) / 100)
  const champs = usePartEtStock(plafond)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The opening value. A share already there: itself. Else « Besoin de la ligne » (Vincent 2026-11-13:
  // what the line still misses once everything it holds elsewhere is counted, to the kilo above; 2 000 Ml
  // on a 2 645 kg order = 564 kg) when the order is clearly bigger than it (over 10 %, the yarn tab's
  // tolerance) or already shared; the whole order when it was sized for the line.
  useEffect(() => {
    if (champs.pose) return
    const dejaAilleurs = reserved - (dim === 'metrage' ? current * rendement : current)
    const manque = Math.max(0, target - dejaAilleurs)
    const besoinKg = dim === 'metrage' ? (rendement > 0 ? Math.ceil(manque / rendement - 0.005) : 0) : Math.ceil(manque - 0.005)
    champs.poser(
      current > 0 ? (row.toute_commande && !resteAutre ? resteDispo : current)
        : besoinKg > 0 && besoinKg <= plafond + 0.005 && (!!resteAutre || autres.length > 0 || resteDispo > besoinKg * 1.1) ? besoinKg
        : !resteAutre && autres.length === 0 ? resteDispo
        : 0,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [champs.pose])

  const value = champs.part
  const delta = value - current
  const over = value > plafond + 0.005
  // Nothing left for the stock: the line takes every piece the other lines leave.
  const toute = !resteAutre && value > 0 && value >= resteDispo - 0.005
  const projected = dim === 'metrage' ? reserved + delta * rendement : reserved + delta
  const sansChangement = Math.abs(delta) <= 0.0001 && (!champs.touche || toute === (current > 0 && row.toute_commande))
  const canSubmit = !busy && champs.pose && !over && !sansChangement
  const pourquoiGrise = busy ? null
    : over ? 'La quantité dépasse le maximum de cette commande.'
    : sansChangement ? (current > 0 ? 'Déjà enregistré : changez la quantité.' : 'Saisissez une quantité.')
    : null

  const parts: PartPoids[] = autres.map((a, i) => ({
    cle: `a${i}`,
    ...partDAutreLigne(a, clientNom),
    kg: a.toute_commande ? Math.max(0, quantite - exactesAutres - value) : Number(a.poids) || 0,
  }))

  const handleSubmit = async () => {
    if (!canSubmit) return
    setError(null)
    setBusy(true)
    try {
      await apiFetch(`/commandes-client/${commandeId}/lignes/${ligneId}/supply/tricotage/${row.id}/affectation`, {
        method: 'PUT',
        body: JSON.stringify({ poids_affecte: value, toute_commande: toute }),
      })
      onSuccess()
      onClose()
    } catch (e) {
      setError((e as { body?: { message?: string } })?.body?.message ?? (e instanceof Error ? e.message : 'Erreur'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <FenetreCommandeTricot
      row={row}
      busy={busy}
      onClose={onClose}
      etat={champs.pose ? null : 'chargement'}
      large={false}
      error={error}
      raison={pourquoiGrise}
      raisonVisible={!sansChangement}
      raisonRouge={over}
      canSubmit={canSubmit}
      onSubmit={handleSubmit}
      jauge={<AffecteGauge projected={projected} target={target} uniteLabel={uniteLabel} libelle="réservé pour la ligne" />}
      gauche={
        <CartePoids totalLabel="Total de la commande" total={quantite} parts={parts}>
          <div>
            <TricoWeightField
              label="Pour cette ligne"
              value={champs.ligneStr}
              onChange={champs.saisirLigne}
              disabled={busy}
              rendement={rendement}
              refLabel={refLabel}
              autoFocus
            />
            {over && (
              <div className="mt-1 flex items-baseline justify-between gap-2 text-[11px] tabular-nums text-destructive font-medium">
                <span>Maximum sur cette commande</span>
                <span>{fmtNum(plafond, 1)} kg</span>
              </div>
            )}
          </div>
          {/* Another line holds « tout le reste »: nothing goes to the stock, that line takes what is left. */}
          {!resteAutre && (
            <TricoWeightField
              label="Pour le stock"
              value={champs.stockStr}
              onChange={champs.saisirStock}
              disabled={busy || !(plafond > 0.005)}
              rendement={rendement}
              refLabel={refLabel}
            />
          )}
        </CartePoids>
      }
    />
  )
}

// ── Tombé-de-métier disponible: per-location table + create-order dialog ──
// Ports the legacy "029 - écru disponible" panel: écru of this fini's écru ref
// available, aggregated by sous-traitant location (grouped chez les
// ennoblisseurs / à l'usine). Ennoblisseur rows carry a "Nouvelle commande"
// button that opens a create-order dialog scoped to that location's stock.

interface AvailableEcruRoll extends RollLite {
  /** Visitage defects of the écru piece (defaut_qualite) — red hover icon (#1282). */
  defects: RollNoteDefect[]
  reserved_elsewhere: boolean
  /** Already reserved to this client line — counted in affecte_total. */
  reserved_to_line: boolean
  /** The other client line a reserved_elsewhere piece is promised to; raison null = it may go on an
   *  order made from this line (same article, order validated — API lib/enno-autres-lignes.ts). */
  reservee_a?: { ligne_id: number; commande_id: number; numero: string; client_nom: string; raison: string | null } | null
}
interface AvailableRollsPayload {
  unite: number
  unite_label: string
  dim: 'metrage' | 'poids'
  rendement: number
  rolls: AvailableEcruRoll[]
}
// Shared chrome for the grouped supply tables below — same container, header
// band and row typography as SupplyTable so the whole drawer tab reads as one
// visual grammar. Groups render as full-width band rows inside the table: zinc on a white
// page, light navy inside the line drawer (zinc vanished on the drawer's zinc ground, 2026-10-23).
function GroupBandRow({ label, colSpan, tiroir = false }: { label: string; colSpan: number; tiroir?: boolean }) {
  return (
    <tr>
      <td colSpan={colSpan} className={cn(
        'px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide',
        tiroir ? 'text-primary/80 bg-primary/10 border-b border-primary/10' : 'text-muted-foreground bg-zinc-200/50 border-b border-border/40',
      )}>
        {label}
      </td>
    </tr>
  )
}

// Create a new ennoblisseur order at ONE dyer, from the line (decision Vincent 2026-10-28: reserving
// and ordering are two gestures). The order dyes the écru reserved to the line at that dyer (all
// pre-selected, the Ennoblissement tab's top zone reserves it). On top, unticked: pieces reserved there
// to OTHER orders of the same article, any client (2026-11-02, one order and one weight band for
// several orders), and free pieces dyed for the stock. Without a piece reserved to the line, no order
// (API 409 sans_matiere_reservee). Rows = the reservation selector's (PieceEcruLigne).
const AUTRE_ARTICLE = 'réservée pour un autre article'

/** A recap row's figures: kg, then the Ml they make (kg × rendement), in two aligned columns. */
function RecapPoids({ kg, rendement }: { kg: number; rendement: number }) {
  return (
    <span className="flex-shrink-0 flex items-baseline gap-3">
      <span className="w-16 text-right font-semibold">{fmtNum(kg, 1)} kg</span>
      <span className="w-14 text-right text-muted-foreground">{rendement > 0 ? `${fmtNum(kg * rendement, 0)} Ml` : ''}</span>
    </span>
  )
}

function CreateEnnoblisseurOrderDialog({
  commandeId, ligne, location, clientNom, reserved, target, dim, uniteLabel, onClose, onSuccess,
}: {
  commandeId: number
  ligne: LigneCommande
  location: LieuEnnoblisseur
  clientNom?: string
  /** Combined affecté already on the line / commanded qty, in the line's dim. */
  reserved: number
  target: number
  dim: 'metrage' | 'poids'
  uniteLabel: string
  onClose: () => void
  onSuccess: () => void
}) {
  const ligneId = ligne.IDligne_commande_client
  const [dateCommande, setDateCommande] = useState(() => new Date().toISOString().slice(0, 10))
  const [dateLivraison, setDateLivraison] = useState('')
  // « Commande urgente » (API lib/urgence-sst.ts): off by default, the dyer gives its délai — on, with
  // its date, when the launch was planned « en urgence » (« Planifier », API lib/lancement-ligne.ts).
  const [urgence, setUrgence] = useState<UrgenceSaisie>(() => urgenceDuPlan(ligne, 'ennoblissement'))
  const [commentaire, setCommentaire] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lastSelectedRef = useRef<number | null>(null)

  const { data, isLoading, isError } = useQuery<AvailableRollsPayload>({
    queryKey: ['commande-client-enno-available', commandeId, ligneId, location.IDsous_traitant],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/lignes/${ligneId}/supply/ennoblissement/available-rolls?magasin=${location.IDsous_traitant}`),
  })

  // Ascending by roll number (3377/1, 3377/2, … 3377/1001) — numeric-aware. A piece reserved to another
  // article is never offered here (it would be dyed into the wrong product, #1261).
  const rolls = useMemo(
    () => [...(data?.rolls ?? [])]
      .filter((r) => !r.reserved_elsewhere || (r.reservee_a && r.reservee_a.raison !== AUTRE_ARTICLE))
      .sort((a, b) => (a.numero ?? '').localeCompare(b.numero ?? '', 'fr', { numeric: true, sensitivity: 'base' })),
    [data],
  )
  const pourLigne = rolls.filter((r) => r.reserved_to_line)
  const pourStock = rolls.filter((r) => !r.reserved_to_line && !r.reserved_elsewhere)
  // Other orders' pieces, one group per order line (by order number).
  const autres = useMemo(() => {
    const m = new Map<number, { a: NonNullable<AvailableEcruRoll['reservee_a']>; rolls: AvailableEcruRoll[] }>()
    for (const r of rolls) {
      if (!r.reserved_elsewhere || !r.reservee_a) continue
      const g = m.get(r.reservee_a.ligne_id) ?? { a: r.reservee_a, rolls: [] }
      g.rolls.push(r)
      m.set(r.reservee_a.ligne_id, g)
    }
    return [...m.values()].sort((x, y) => x.a.numero.localeCompare(y.a.numero, 'fr', { numeric: true }))
  }, [rolls])
  const envoyable = (r: AvailableEcruRoll) => !r.reserved_elsewhere || r.reservee_a?.raison === null
  // The line's reserved pieces start selected: they are what the order is for.
  const preselected = useRef(false)
  useEffect(() => {
    if (preselected.current || !data) return
    preselected.current = true
    setSelected(new Set(pourLigne.map((r) => r.id)))
  }, [data, pourLigne])
  const rendement = data?.rendement ?? 0
  const mlParKg = dim === 'metrage' ? rendement : 0

  // Shift+click ranges run over the selectable rows, in the order shown (§44).
  const orderedIds = [...pourLigne, ...autres.flatMap((g) => g.rolls), ...pourStock].filter(envoyable).map((r) => r.id)
  const kgDe = (rs: AvailableEcruRoll[]) => rs.filter((r) => selected.has(r.id)).reduce((s, r) => s + (Number(r.poids) || 0), 0)
  const kgLigne = kgDe(pourLigne)
  const kgStock = kgDe(pourStock)
  const kgAutres = autres.map((g) => ({ a: g.a, kg: kgDe(g.rolls) }))
  const nbLigne = pourLigne.filter((r) => selected.has(r.id)).length
  const selectedKg = kgLigne + kgStock + kgAutres.reduce((s, g) => s + g.kg, 0)
  const selectedMl = selectedKg * rendement

  const handleToggle = (id: number, shiftKey: boolean) => {
    const anchor = lastSelectedRef.current
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = orderedIds.indexOf(anchor)
      const b = orderedIds.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        // §44: Shift+clicking an already-selected end clears the range.
        const deselect = selected.has(id)
        setSelected((prev) => {
          const next = new Set(prev)
          for (let i = lo; i <= hi; i++) { if (deselect) next.delete(orderedIds[i]); else next.add(orderedIds[i]) }
          return next
        })
        return
      }
    }
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
    lastSelectedRef.current = id
  }

  const urgenceManque = urgenceSaisieManque(urgence, dateLivraison || null)
  const canSubmit = nbLigne > 0 && dateCommande.length > 0 && !urgenceManque && !busy
  const blocage = pourLigne.length === 0
    ? `Aucune pièce réservée à la ligne chez ${location.location_nom}`
    : nbLigne === 0
      ? 'Sélectionnez les pièces réservées à envoyer'
      : dateCommande.length === 0
        ? 'Indiquez la date de commande'
        : urgenceManque
  const handleSubmit = async () => {
    if (!canSubmit) return
    setError(null)
    setBusy(true)
    try {
      await apiFetch(`/commandes-client/${commandeId}/lignes/${ligneId}/supply/ennoblissement/orders`, {
        method: 'POST',
        body: JSON.stringify({
          IDsous_traitant: location.IDsous_traitant,
          date_commande: inputDateToHfsql(dateCommande),
          date_livraison: dateLivraison ? inputDateToHfsql(dateLivraison) : undefined,
          commentaire: commentaire.trim() || undefined,
          stockEcruIds: Array.from(selected),
          ...(urgence.active ? { urgence: { date_souhaitee: urgence.date } } : {}),
        }),
      })
      onSuccess()
      onClose()
    } catch (e: any) {
      setError((e as { body?: { message?: string } })?.body?.message ?? (e instanceof Error ? e.message : 'Erreur'))
    } finally {
      setBusy(false)
    }
  }

  const inputCls = 'w-full h-9 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
  const lien = 'flex-shrink-0 normal-case tracking-normal font-medium hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-default'
  // A group = a heading on the dialog's ground (same grammar as the reservation selector: title,
  // count + kg, Tout / Aucun over its selectable pieces), then the white card of rows.
  const groupe = (titre: string, rs: AvailableEcruRoll[]) => {
    const choisissables = rs.filter(envoyable)
    return (
      <section className="space-y-1.5">
        <div className="flex items-baseline gap-2 px-1 text-[11px] uppercase tracking-wide">
          <span className="min-w-0 truncate font-semibold text-muted-foreground">{titre}</span>
          <span className="ml-auto flex-shrink-0 normal-case tracking-normal text-muted-foreground tabular-nums">
            {rs.length} pièce{rs.length > 1 ? 's' : ''} · {fmtNum(rs.reduce((s, r) => s + (Number(r.poids) || 0), 0), 1)} kg
          </span>
          {choisissables.length > 0 && (
            <>
              <button type="button" disabled={busy || choisissables.every((r) => selected.has(r.id))}
                onClick={() => setSelected((prev) => new Set([...prev, ...choisissables.map((r) => r.id)]))}
                className={cn(lien, 'text-accent')}>Tout</button>
              <button type="button" disabled={busy || !choisissables.some((r) => selected.has(r.id))}
                onClick={() => setSelected((prev) => new Set([...prev].filter((id) => !choisissables.some((r) => r.id === id))))}
                className={cn(lien, 'text-muted-foreground')}>Aucun</button>
            </>
          )}
        </div>
        <PiecesEcruCarte>
          {rs.map((r) => {
            const ok = envoyable(r)
            return (
              <PieceEcruLigne
                key={r.id}
                piece={r}
                mlParKg={mlParKg}
                choisi={selected.has(r.id)}
                bloquee={!ok || busy}
                estompee={!ok}
                title={ok ? undefined : `Commande ${r.reservee_a?.numero} : ${r.reservee_a?.raison}`}
                onBasculer={(shift) => handleToggle(r.id, shift)}
                note={!ok && (
                  <Badge variant="outline" className="text-[10px] py-0 px-1.5 border-zinc-300 text-muted-foreground bg-zinc-100">{r.reservee_a?.raison}</Badge>
                )}
              />
            )
          })}
        </PiecesEcruCarte>
      </section>
    )
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      {/* §18.D banded dialog — same composition as « Lancer le tricotage ». */}
      <DialogContent className="max-w-5xl w-[94vw] h-[85vh] p-0 border-0 bg-primary overflow-hidden flex flex-col">
        <div className="flex-shrink-0 flex items-center gap-2.5 rounded-t-lg border-b-2 border-gold bg-primary px-4 py-2.5">
          <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
            <Droplets className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">
              Envoyer en ennoblissement — {location.location_nom}
            </h2>
            <p className="text-xs text-white/70 truncate">
              {ligne.ref_label || `Réf ${ligne.IDreference}`}
              {ligne.colori_reference && ` - ${ligne.colori_reference}`}
              {clientNom ? ` · ${clientNom}` : ''} · Maj+clic pour une plage
            </p>
          </div>
          <Button
            variant="ghost" size="icon" title="Fermer" disabled={busy} onClick={onClose}
            className="h-8 w-8 flex-shrink-0 text-white/80 hover:bg-white/15 hover:text-white"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 min-h-0 bg-zinc-100 p-4 grid grid-cols-1 md:grid-cols-[360px,1fr] gap-4 overflow-y-auto md:overflow-hidden">
          {/* What the user decides: the dates and the comment, which takes the height left by the recap */}
          <div className="flex flex-col gap-3 md:min-h-0 md:overflow-y-auto scrollbar-transparent">
            <div className="flex-1 flex flex-col rounded-lg border-l-4 border-l-accent/70 border border-border/60 bg-card shadow-sm p-4 space-y-3">
              <h3 className="text-sm font-semibold">Commande</h3>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Date de commande</label>
                <input type="date" value={dateCommande} onChange={(e) => setDateCommande(e.target.value)} className={inputCls} />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Date d’expédition</label>
                <input type="date" value={dateLivraison} onChange={(e) => setDateLivraison(e.target.value)} className={inputCls} />
              </div>
              <UrgenceChoix value={urgence} onChange={setUrgence} disabled={busy} qui={location.location_nom || 'l’ennoblisseur'} avant={dateLivraison || null} />
              <div className="flex-1 flex flex-col gap-1">
                <label className="text-xs font-medium text-muted-foreground">Commentaire</label>
                <textarea value={commentaire} onChange={(e) => setCommentaire(e.target.value)} disabled={busy}
                  placeholder="Commentaire de la commande ennoblisseur"
                  className="flex-1 min-h-[6rem] w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-none" />
              </div>
            </div>

            <div className="flex-shrink-0 rounded-lg border border-border/60 bg-card shadow-sm overflow-hidden">
              <div className="p-4 space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Rouleaux envoyés</p>
                <p className="text-xl font-bold tabular-nums">
                  {selected.size} <span className="text-sm font-medium text-muted-foreground">rouleau{selected.size > 1 ? 'x' : ''}</span>
                </p>
                <p className="text-sm tabular-nums text-muted-foreground">
                  {fmtNum(selectedKg, 1)} kg · {fmtNum(selectedMl, 0)} Ml
                </p>
              </div>
              <div className="px-4 py-3 border-t border-border/60 bg-zinc-50 space-y-1 text-xs tabular-nums">
                <p className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-muted-foreground min-w-0"><Link2 className="h-3.5 w-3.5 flex-shrink-0" /><span className="truncate">Cette commande</span></span>
                  <RecapPoids kg={kgLigne} rendement={rendement} />
                </p>
                {kgAutres.map(({ a, kg }) => (
                  <p key={a.ligne_id} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-muted-foreground min-w-0">
                      <Link2 className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className="truncate" title={`Commande ${a.numero}${a.client_nom ? ` · ${a.client_nom}` : ''}`}>Commande {a.numero}{a.client_nom ? ` · ${a.client_nom}` : ''}</span>
                    </span>
                    <RecapPoids kg={kg} rendement={rendement} />
                  </p>
                ))}
                <p className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-muted-foreground"><Unlink className="h-3.5 w-3.5" />Stock</span>
                  <RecapPoids kg={kgStock} rendement={rendement} />
                </p>
              </div>
            </div>
          </div>

          {/* The pieces at the dyer: the line's reserved ones, other orders' of the same article, the free ones */}
          <section className="min-h-0 flex flex-col gap-4 overflow-y-auto scrollbar-transparent p-0.5">
            {isLoading && <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="h-12 bg-card animate-pulse rounded-lg" />)}</div>}
            {isError && (
              <div className="flex flex-col items-center justify-center py-10 text-destructive">
                <AlertCircle className="h-6 w-6 mb-2" /><p className="text-sm">Erreur de chargement</p>
              </div>
            )}
            {!isLoading && !isError && (
              <>
                {pourLigne.length === 0
                  ? (
                    <section className="space-y-1.5">
                      <p className="px-1 text-[11px] uppercase tracking-wide font-semibold text-muted-foreground">Réservées à la ligne chez {location.location_nom}</p>
                      <p className="px-1 text-xs text-muted-foreground italic">Aucune : réservez d’abord le tombé de métier dans l’onglet Ennoblissement.</p>
                    </section>
                  )
                  : groupe(`Réservées à la ligne chez ${location.location_nom}`, pourLigne)}
                {autres.map((g) => (
                  <div key={g.a.ligne_id}>
                    {groupe(`Réservées à la commande ${g.a.numero}${g.a.client_nom ? ` · ${g.a.client_nom}` : ''}`, g.rolls)}
                  </div>
                ))}
                {pourStock.length > 0 && groupe('En plus pour le stock', pourStock)}
              </>
            )}
          </section>
        </div>

        <div className="flex-shrink-0 rounded-b-lg border-t border-border/60 bg-zinc-200 px-4 py-3">
          {!!error && (
            <div className="mb-2 flex items-start gap-1.5 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" /><span className="break-words">{error}</span>
            </div>
          )}
          <div className="flex items-center gap-3">
            <AffecteGauge projected={reserved} target={target} uniteLabel={uniteLabel} clientNom={clientNom} />
            {blocage && !busy && <span className="flex-shrink-0 text-sm text-muted-foreground">{blocage}</span>}
            <div className="flex gap-2 flex-shrink-0">
              <Button variant="outline" onClick={onClose} disabled={busy}>Annuler</Button>
              <Button onClick={handleSubmit} disabled={!canSubmit} title={blocage ?? undefined}>
                {busy
                  ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Création…</>
                  : <><Droplets className="h-3.5 w-3.5 mr-1.5" />Créer la commande</>}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ── Line matter gauge ──
// Where the line's matter stands, at a glance (Vincent 2026-10-23): one segment per stage, from
// the furthest along to the least — sequential greens, darker = further along — and the label says
// how much of the quantity is in the circuit. The yarn reserved (Fil tab) is its last stage: the
// écru the scarcest reserved yarn lets the line make, never beyond what the other stages leave.

const ETAPES_MATIERE = [
  { key: 'expedie', label: 'Expédié', color: '#166534' },
  { key: 'pret', label: 'Prêt', color: '#16a34a' },
  { key: 'ennoblissement', label: 'En ennoblissement', color: '#4ade80' },
  { key: 'tricotage', label: 'En tricotage', color: '#86efac' },
  { key: 'fil', label: 'Fil réservé', color: '#bbf7d0' },
] as const

function LigneMatiereGauge({ line, target }: { line: LigneCommande; target: number }) {
  const a = line.avancement ?? { expedie: 0, pret: line.affecte, ennoblissement: 0, tricotage: 0, fil: 0 }
  // The reserved yarn counts the écru it will really make (freinte only, no safety margin) and may
  // go beyond the line (decision Vincent 2026-10-26: a whole 660 kg order for 1 440 Ml → ~1 537 Ml).
  const parts = ETAPES_MATIERE.map((e) => ({ ...e, v: Math.max(0, a[e.key]) })).filter((p) => p.v > 0.05)
  const total = parts.reduce((s, p) => s + p.v, 0)
  const base = Math.max(target, total)
  const complet = target > 0 && total >= target - 0.05
  // The split by stage is in the hover (Vincent 2026-10-28: no legend under the bar): the status
  // pill already says where the line stands, the figure on the right how much is in the circuit.
  const detail = parts.length === 0 ? null : (
    <div className="w-max min-w-[220px] py-1 font-normal">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Matière de la ligne</p>
      <div className="mt-1.5 space-y-1">
        {parts.map((p) => (
          <div key={p.key}>
            <div className="flex items-center gap-2 text-xs tabular-nums">
              <span className="h-2.5 w-2.5 rounded-sm flex-shrink-0" style={{ backgroundColor: p.color, boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.08)' }} />
              <span className="flex-1">{p.label}</span>
              <span className="font-semibold">{fmtNum(p.v, 1)} {line.unite_label}</span>
            </div>
            {/* The reserved yarn carries a 5 % margin for knitting defects, hence a gauge beyond the order;
                the freinte is not said: that yarn is really lost (Vincent 2026-10-29). Once launched the margin
                is in the knitting (the launch takes every kg reserved): said there only while the gauge is
                beyond the order, i.e. while the margin is still there. */}
            {(p.key === 'fil' || (p.key === 'tricotage' && total > target + 0.05)) && (
              <p className="pl-[18px] text-[11px] text-muted-foreground">dont 5 % pour les défauts de tricotage</p>
            )}
          </div>
        ))}
      </div>
      <div className="mt-1.5 pt-1.5 border-t border-border/60 flex items-center gap-2 text-xs tabular-nums">
        <span className="flex-1 text-muted-foreground">Dans le circuit</span>
        <span className={cn('font-semibold', complet && 'text-green-700')}>{fmtNum(total, 1)} / {fmtNum(target, 1)} {line.unite_label}</span>
      </div>
    </div>
  )
  const jauge = (
    // py-1.5 widens the hover target well beyond the 8 px bar.
    <div className="flex items-center gap-2 py-1.5">
      <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-zinc-200">
        {parts.map((p, i) => (
          <div
            key={p.key}
            className={cn('h-full transition-all', i > 0 && 'border-l border-white')}
            style={{ width: `${base > 0 ? (p.v / base) * 100 : 0}%`, backgroundColor: p.color }}
          />
        ))}
      </div>
      <span className={cn('text-xs tabular-nums flex-shrink-0', complet ? 'text-green-700 font-medium' : 'text-muted-foreground')}>
        {fmtNum(total, 1)} / {fmtNum(target, 1)} {line.unite_label}
      </span>
    </div>
  )
  return (
    <div className="mt-1">
      {detail ? <Tooltip followCursor content={detail} className="flex w-full [&>div]:flex-1">{jauge}</Tooltip> : jauge}
    </div>
  )
}

// ── Tricotage: create a knit order at a yarn-holding knitter ──
// Since 2026-10-28 (Vincent: reserving and ordering are two gestures) the line's part is knitted only
// with the yarn reserved to it here, the « pour le stock » part may take free lots (API 409
// sans_matiere_reservee / fil_non_reserve).
// Mirrors the legacy "Commande de Tricotage Malterre" modal launched from the
// Tricotage tab, generalized to any tricoteur location of the stock-fil
// panel: two kg inputs (affecté to this client commande / for the ETM stock)
// with live ml conversions, and the yarn lots the order goes out with
// (LotsFilPicker — decision Vincent 2026-10-23: no order leaves without all
// its yarn, API lib/lancement-tricotage.ts), and a footer gauge of the line's
// affected métrage. TRM orders get the cross-ledger mirror + Attente_Delai;
// external tricoteurs start Non_Envoye (bon de commande sent from the sst screen).

type TricoOrderYarn = FilALancer
/** Another client line the knitting order may knit for too (LIVA #1398, API lib/trico-autres-lignes.ts):
 *  same écru and coloris, its yarn reserved in stock at this knitter. */
interface AutreLigneTricot {
  ligneId: number
  commandeId: number
  numero: string
  client_nom: string
  article: string
  /** YYYYMMDD or '' */
  delai: string
  /** écru kg its reserved yarn makes */
  ecru_kg: number
  lots: { id: number; kg: number }[]
  meme_commande: boolean
  /** why it cannot join; null = it can */
  raison: string | null
}
interface TricoNewOrderContext {
  applicable: boolean
  ecru_ref_label?: string
  ecru_coloris_label?: string
  rendement?: number
  yarns?: TricoOrderYarn[]
  autres_lignes?: AutreLigneTricot[]
}

function CreateTricotageOrderDialog({
  commandeId, ligne, location, clientNom, reserved, target, dim, uniteLabel, onClose, onSuccess,
}: {
  commandeId: number
  ligne: LigneCommande
  /** The knitter whose band (reserved yarn in stock) launched the dialog. */
  location: LieuTricoteur
  clientNom?: string
  /** Already affected to this line / commanded quantity, in the line's dim. */
  reserved: number
  target: number
  dim: 'metrage' | 'poids'
  uniteLabel: string
  onClose: () => void
  onSuccess: () => void
}) {
  const ligneId = ligne.IDligne_commande_client
  const [affecteStr, setAffecteStr] = useState('')
  const [stockStr, setStockStr] = useState('')
  // No lot to tick here (Vincent 2026-11-26): an order made from a line leaves with the yarn reserved to
  // its lines, on the lots it was reserved on. The lots follow the weights (the reservations first, then
  // the oldest lot for the stock part) and are shown as a reading. Choosing a lot is done by reserving
  // it (« Réserver du fil »); a knitting for the stock alone is made on Sous-traitants › Tricotage.
  const choix: ChoixLots = {}
  // The other client lines the order knits for too (LIVA #1398): ticked, their reserved yarn leaves
  // with this order and each keeps its share. Nothing is ticked by default: the person decides.
  const [jointes, setJointes] = useState<number[]>([])
  const ancreJointe = useRef<number | null>(null)
  // No date is asked of the knitter: it gives its délai (Attente délai). Pressed, the order goes out
  // « en urgence » with the date wished (API lib/urgence-sst.ts, Vincent 2026-11-16) — already on, with
  // its date, when the launch was planned « en urgence » (« Planifier »).
  const [urgence, setUrgence] = useState<UrgenceSaisie>(() => urgenceDuPlan(ligne, 'tricotage'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { data: ctx, isLoading } = useQuery<TricoNewOrderContext>({
    queryKey: ['commande-client-trico-neworder', commandeId, ligneId, location.magasin_id],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/lignes/${ligneId}/supply/tricotage/new-order-context?magasin=${location.magasin_id}`),
  })
  const rendement = ctx?.rendement ?? 0
  const yarns = ctx?.yarns ?? []
  const autres = ctx?.autres_lignes ?? []
  const joignables = autres.filter((a) => !a.raison && a.ecru_kg > 0)
  const lignesJointes = joignables.filter((a) => jointes.includes(a.ligneId))
  const kgJointes = Math.round(lignesJointes.reduce((s, a) => s + a.ecru_kg, 0) * 100) / 100
  // The lots as this launch sees them: the yarn of the ticked lines is reserved to it too.
  const yarnsVus = useMemo(
    () => avecLignesJointes(ctx?.yarns ?? [], (ctx?.autres_lignes ?? []).filter((a) => !a.raison && jointes.includes(a.ligneId)).flatMap((a) => a.lots)),
    [ctx, jointes],
  )
  // §44: plain click toggles and anchors, Shift+click applies the range over the lines that can join.
  const cocherJointe = (id: number, shift: boolean) => {
    const ordre = joignables.map((a) => a.ligneId)
    const ancre = ancreJointe.current
    setJointes((prev) => {
      const next = new Set(prev)
      if (shift && ancre !== null && ancre !== id && ordre.includes(ancre)) {
        const [a, b] = [ordre.indexOf(ancre), ordre.indexOf(id)]
        const [lo, hi] = a < b ? [a, b] : [b, a]
        const retirer = prev.includes(id)
        for (let i = lo; i <= hi; i++) { if (retirer) next.delete(ordre[i]); else next.add(ordre[i]) }
      } else if (next.has(id)) next.delete(id)
      else next.add(id)
      return ordre.filter((x) => next.has(x))
    })
    if (!shift || ancre === null) ancreJointe.current = id
  }

  // « Affecté » = what the line still needs (in kg of écru, rounded up to the
  // 100 g so it covers it): filled when the dialog opens and, if it was emptied,
  // when a lot is ticked. Weight and lots stay linked both ways: a weight ticks
  // the lots that cover it, a ticked lot brings the line's need. Never the
  // lot's capacity: a 1 648 kg lot would « affect » 1 750 kg to a 28 kg line.
  // From the line, its part is knitted ONLY with the yarn reserved to it at this knitter (decision
  // Vincent 2026-10-28, API filNonReserve): the most it can take = the écru that yarn makes, the
  // scarcest yarn deciding, after the freinte. Free yarn only goes « pour le stock ».
  const couvertKg = (() => {
    let min = Infinity
    for (const y of yarns) {
      if (!(y.pourcentage > 0)) continue
      const kg = y.stock.reduce((s, l) => s + (Number(l.reserve_ligne) || 0), 0)
      min = Math.min(min, (kg / (y.pourcentage / 100)) * (1 - (y.freinte || 0)))
    }
    return Number.isFinite(min) ? Math.floor(min * 10) / 10 : 0
  })()
  // Option A (Vincent 2026-10-29): the line's part = ALL the écru its reserved yarn makes, its 5 % safety
  // margin included — the knitter gets every kg reserved and gives back the écru; the line then reads
  // beyond its quantity until knitting defects eat the margin (150 / 142 Ml → 142 / 142 at 5 % defects).
  const resteKg = (() => {
    const reste = target - reserved
    const besoin = Math.ceil((dim === 'metrage' ? (rendement > 0 ? reste / rendement : 0) : reste) * 10) / 10
    const kg = couvertKg > 0 && besoin > 0 ? couvertKg : Math.min(couvertKg, besoin)
    return kg > 0 ? String(kg).replace('.', ',') : ''
  })()
  const prefilled = useRef(false)
  useEffect(() => {
    if (prefilled.current || !ctx) return
    prefilled.current = true
    if (resteKg) setAffecteStr(resteKg)
  }, [ctx, resteKg])
  const saisirAffecte = setAffecteStr
  const saisirStock = setStockStr

  const parseKg = (s: string) => {
    const v = parseFloat(s.replace(',', '.'))
    return Number.isFinite(v) ? v : 0
  }
  const affecte = parseKg(affecteStr)
  const stock = parseKg(stockStr)
  const total = Math.round((affecte + stock + kgJointes) * 100) / 100
  // Footer gauge: current affected + the new allocation, in the line's dim
  // (legacy: "801 / 800 Ml affecté à la commande de Le slip Français").
  const projected = dim === 'metrage' ? reserved + affecte * rendement : reserved + affecte
  const fil = couvertureFils(yarnsVus, total, choix)
  const surReserve = affecte > couvertKg + 0.05
  const urgenceManque = urgenceSaisieManque(urgence)
  const canSubmit = affecte > 0 && !surReserve && stock >= 0 && fil.couvert && !urgenceManque && !busy
  const blocage = !(couvertKg > 0)
    ? `Aucun fil réservé à la ligne chez ${location.magasin_nom}`
    : !(affecte > 0)
      ? 'Saisissez le poids à tricoter pour la commande'
      : surReserve
        ? `Au plus ${fmtNum(couvertKg, 1)} kg pour la commande : c’est ce que couvre le fil réservé`
        : !fil.couvert
          ? `Pas assez de fil libre chez ${location.magasin_nom} : réduisez le poids pour le stock`
          : urgenceManque

  const handleSubmit = async () => {
    if (!canSubmit) return
    setError(null)
    setBusy(true)
    try {
      await apiFetch(`/commandes-client/${commandeId}/lignes/${ligneId}/supply/tricotage/orders`, {
        method: 'POST',
        body: JSON.stringify({
          IDsous_traitant: location.magasin_id, poids_affecte: affecte, poids_stock: stock, lots: fil.lots,
          autres_lignes: lignesJointes.map((a) => a.ligneId),
          ...(urgence.active ? { urgence: { date_souhaitee: urgence.date } } : {}),
        }),
      })
      onSuccess()
      onClose()
    } catch (e) {
      setError((e as { body?: { message?: string } })?.body?.message ?? (e instanceof Error ? e.message : 'Erreur'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      {/* §18.D banded dialog: navy band, zinc body of white cards, zinc footer.
          bg-primary + border-0 + opaque layers = no white edge at the corners. */}
      <DialogContent className="max-w-4xl w-[94vw] p-0 border-0 bg-primary overflow-hidden max-h-[90dvh] flex flex-col">
        <div className="flex-shrink-0 flex items-center gap-2.5 rounded-t-lg border-b-2 border-gold bg-primary px-4 py-2.5">
          <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
            <KnitIcon className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">
              Lancer le tricotage — {location.magasin_nom}
            </h2>
            <p className="text-xs text-white/70 truncate">
              {ctx?.ecru_ref_label ? `${ctx.ecru_ref_label}${ctx.ecru_coloris_label ? ` - ${ctx.ecru_coloris_label}` : ''}` : '…'}
              {clientNom ? ` · ${clientNom}` : ''}
            </p>
          </div>
          <Button
            variant="ghost" size="icon" title="Fermer" disabled={busy} onClick={onClose}
            className="h-8 w-8 flex-shrink-0 text-white/80 hover:bg-white/15 hover:text-white"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto bg-zinc-100 p-4 scrollbar-transparent">
          <div className="grid grid-cols-1 md:grid-cols-[300px,1fr] gap-4 items-start">
            {/* What the user decides: the weight (gold edge = written by the confirm) */}
            {/* The other lines ticked on the right, each with its part: with the two fields, this card
                IS the order's répartition (the same card as on an existing order, PartTricotageDialog). */}
            <CartePoids
              totalLabel="Total à tricoter"
              total={total}
              parts={lignesJointes.map((a) => ({
                cle: String(a.ligneId),
                label: `Pour ${a.article || `la commande ${a.numero}`}`,
                kg: a.ecru_kg,
                titre: `${a.client_nom} · N° ${a.numero}`,
              }))}
              pied={
                <UrgenceChoix value={urgence} onChange={setUrgence} disabled={busy}
                  qui={location.magasin_id === 1 ? 'Tricotage Malterre' : location.magasin_nom || 'le tricoteur'} />
              }
            >
              <TricoWeightField
                label="Pour cette ligne"
                value={affecteStr}
                onChange={saisirAffecte}
                disabled={busy}
                rendement={rendement}
                refLabel={ligne.ref_label}
                autoFocus
              />
              <TricoWeightField
                label="Pour le stock"
                value={stockStr}
                onChange={saisirStock}
                disabled={busy}
                rendement={rendement}
                refLabel={ligne.ref_label}
              />
            </CartePoids>

            <div className="min-w-0 space-y-4">
            {/* Who else the order knits for (LIVA #1398): the other client lines of the same knit whose
                yarn is reserved here. Shown only when there is one. */}
            {autres.length > 0 && (
              <section className="min-w-0 space-y-2">
                <h3 className="text-sm font-semibold">Tricoter aussi pour</h3>
                <div className="rounded-lg border border-border/60 bg-card shadow-sm p-3 space-y-1.5">
                  {autres.map((a) => {
                    const off = !!a.raison || !(a.ecru_kg > 0)
                    const coche = !off && jointes.includes(a.ligneId)
                    // Another order: whose it is and when it is due. The same order: the article says it all.
                    const dOu = a.meme_commande ? '' : [a.client_nom, `N° ${a.numero}`, a.delai ? `prête le ${formatHfsqlDate(a.delai)}` : ''].filter(Boolean).join(' · ')
                    return (
                      <div
                        key={a.ligneId}
                        role="checkbox"
                        aria-checked={coche}
                        title={a.raison
                          ? `Ne peut pas partir sur cette commande : ${a.raison}`
                          : `Son fil réservé chez ${location.magasin_nom} part sur cette commande, la ligne garde sa part`}
                        onClick={(e) => { if (!off && !busy) cocherJointe(a.ligneId, e.shiftKey) }}
                        className={cn(
                          'flex items-center gap-2.5 rounded-md border px-2.5 py-1.5 select-none transition-colors',
                          coche ? 'border-accent/50 bg-accent/[0.06]' : 'border-border/60 bg-zinc-50',
                          off || busy ? 'opacity-50' : 'cursor-pointer hover:border-accent/50',
                        )}
                      >
                        <input
                          type="checkbox" checked={coche} disabled={off || busy} readOnly
                          className="h-4 w-4 rounded border-input text-accent pointer-events-none flex-shrink-0"
                        />
                        <p className="min-w-0 flex-1 text-sm truncate">
                          <span className="font-semibold">{a.article || `Commande ${a.numero}`}</span>
                          {(a.raison || dOu) && <span className="text-muted-foreground"> · {a.raison ?? dOu}</span>}
                        </p>
                        <span className="flex-shrink-0 text-sm font-semibold tabular-nums">{fmtNum(a.ecru_kg, 1)} kg</span>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}

            {/* What it takes: the yarn lots, read live from the weight */}
            <section className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold">
                Fil pris chez {location.magasin_nom}
              </h3>
              {isLoading ? (
                <div className="space-y-3">{[1, 2].map((i) => <div key={i} className="h-32 bg-card animate-pulse rounded-lg" />)}</div>
              ) : (
                <LotsFilPicker
                  yarns={yarnsVus}
                  kgCommande={affecte + kgJointes}
                  kgStock={stock}
                  choix={choix}
                  onChoix={() => {}}
                  lectureSeule
                  magasinNom={location.magasin_nom}
                  disabled={busy}
                  aideEnCommande="Réservez ce fil dans l’onglet Fil de la ligne : le tricotage se lance à son arrivée."
                  emporterReserve
                />
              )}
            </section>
            </div>
          </div>
        </div>

        <div className="flex-shrink-0 rounded-b-lg border-t border-border/60 bg-zinc-200 px-4 py-3">
          {!!error && (
            <div className="mb-2 flex items-start gap-1.5 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" /><span className="break-words">{error}</span>
            </div>
          )}
          <div className="flex items-center gap-3">
            <AffecteGauge projected={projected} target={target} uniteLabel={uniteLabel} clientNom={clientNom} />
            {blocage && !busy && <span className="flex-shrink-0 text-sm text-muted-foreground">{blocage}</span>}
            <div className="flex gap-2 flex-shrink-0">
              <Button variant="outline" onClick={onClose} disabled={busy}>Annuler</Button>
              <Button onClick={handleSubmit} disabled={!canSubmit} title={blocage ?? undefined}>
                {busy
                  ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Création…</>
                  : <><KnitIcon className="h-3.5 w-3.5 mr-1.5" />Créer la commande</>}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// Weight input row of the knit-order modal: label above, right-aligned input
// with an inset "kg" unit, Ml conversion hint underneath (mirrors the legacy
// modal's "Environ X Ml de 029A" captions). Top-level component so the input
// keeps its identity (and focus) across parent re-renders.
function TricoWeightField({
  label, value, onChange, disabled, rendement, refLabel, autoFocus,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  disabled: boolean
  rendement: number
  refLabel?: string | null
  autoFocus?: boolean
}) {
  const parsed = parseFloat(value.replace(',', '.'))
  const kg = Number.isFinite(parsed) ? parsed : 0
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <div className="relative">
        <input
          type="text" inputMode="decimal" value={value} disabled={disabled}
          onChange={(e) => onChange(e.target.value)} placeholder="0" autoFocus={autoFocus}
          className="w-full h-10 pl-3 pr-10 text-base font-semibold text-right tabular-nums rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">kg</span>
      </div>
      <p className="text-[11px] text-muted-foreground italic text-right tabular-nums h-4">
        {kg !== 0 && rendement > 0 ? `≈ ${fmtNum(kg * rendement, 1)} Ml${refLabel ? ` de ${refLabel}` : ''}` : ''}
      </p>
    </div>
  )
}

// ── Line create/edit dialog ────────────────────────────

function LineFormDialog({
  open, commande, line, onClose, onSuccess,
}: {
  open: boolean
  commande: CommandeDetail
  line: LigneCommande | null
  onClose: () => void
  /** Called after a save with the fini (ref, coloris) pairs whose quantity
   *  changed — before and after — so the caller can check the côtes paired
   *  with them (LIVA #1217). Empty when nothing that moves a band changed. */
  onSuccess: (molletons: FiniPair[]) => void
}) {
  const isNew = line === null
  const [form, setForm] = useState<LineFormState>(emptyLineForm)
  const [error, setError] = useState<string | null>(null)
  // Price lock: when locked, the price auto-fills from the tariff and the input
  // is read-only (the legacy padlock). New lines start locked (auto); existing
  // lines start unlocked so a previously-saved/overridden price is preserved.
  const [priceLocked, setPriceLocked] = useState(true)
  // Manual price override is permission-gated: without it the padlock is hidden
  // and tariff-priced lines (écru/fini) keep their computed/saved price.
  const canUnlockPrice = useHasPermission('deverrouiller_tarifs')
  // Debounced quantity for the auto-price query (avoid a request per keystroke).
  const [debouncedQuantite, setDebouncedQuantite] = useState('')
  // Divers (type 3) don't go through the roll-tranche tariff: their price is a
  // flat per-(ref, variation1, variation2) cell of the tarif_divers grid. Same
  // resolver + free manual override as the Expéditions article dialog — no
  // padlock, because this is a catalogue price, not a computed tariff.
  const [diversPrixTouched, setDiversPrixTouched] = useState(false)
  // In préparation the line's date is computed (doctrine des délais §5 ter): shown, never stored, until
  // the person picks another one (Vincent 2026-10-29). Open = a date of its own is being typed.
  const [autreDate, setAutreDate] = useState(false)
  const autreDateRef = useRef<HTMLInputElement>(null)
  const preteLeRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setAutreDate(!!line?.date_livraison)
    if (line) {
      setForm({
        type: line.type || 2,
        IDreference: line.IDreference || 0,
        IDcolori: line.IDcolori || 0,
        IDVariation1: line.IDVariation1 || 0,
        IDVariation2: line.IDVariation2 || 0,
        quantite: line.quantite != null ? String(line.quantite) : '',
        unite: line.unite || 3,
        // `prix` is a 4-byte REAL (13.36 reads back 13.359999…): show the centime.
        prix: line.prix != null ? String(Math.round(Number(line.prix) * 100) / 100) : '',
        date_livraison: hfsqlDateToInput(line.date_livraison),
        mode_livraison: line.mode_livraison ?? 'des_que_prete',
        report_motif: '',
        report_imputable: '',
        commentaire: line.commentaire ?? '',
        enEtude: attendEtude(line),
        IDetude_col: line.IDetude_col || 0,
      })
      setPriceLocked(false) // preserve the saved price until the user re-locks
      // Same intent for divers, except a stored 0 is not a price worth keeping
      // (lines created before divers were grid-priced) — let the grid fill it.
      setDiversPrixTouched(Number(line.prix) > 0)
    } else {
      // An order shipped « ensemble »: a new line starts at the common date (Vincent 2026-10-30).
      const commune = commande.expedition_groupee ? dateCommune(commande.lignes) : ''
      setForm(commune ? { ...emptyLineForm, date_livraison: hfsqlDateToInput(commune) } : emptyLineForm)
      setAutreDate(!!commune)
      setPriceLocked(true)
      setDiversPrixTouched(false)
    }
    setError(null)
  }, [open, line])

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuantite(form.quantite), 300)
    return () => clearTimeout(t)
  }, [form.quantite])

  // The earliest date of the line as typed (API lookups/au-plus-tot): from its matter reserved when it
  // exists, none for a new one; recomputed on référence, coloris, unité, quantité. `date` = the margin.
  const quantiteNum = Number(String(debouncedQuantite).replace(',', '.')) || 0
  const auPlusTotQ = useQuery<AuPlusTot | null>({
    queryKey: ['commande-client-au-plus-tot', line?.IDligne_commande_client ?? 0, form.type, form.IDreference, form.IDcolori, form.unite, quantiteNum, autreDate ? form.date_livraison : ''],
    queryFn: () => apiFetch(`/commandes-client/lookups/au-plus-tot?${new URLSearchParams({
      ligne: String(line?.IDligne_commande_client ?? 0), type: String(form.type), ref: String(form.IDreference), colori: String(form.IDcolori),
      unite: String(form.unite), quantite: String(quantiteNum), date: autreDate ? form.date_livraison : '',
    })}`),
    enabled: open && !!commande.en_preparation && form.type !== 3 && !form.enEtude && form.IDreference > 0 && quantiteNum > 0,
    placeholderData: (prev) => prev,
  })

  // Auto-price + roll-count note (PrixDeVenteV4 port). Écru/fini + Kg/Ml only.
  const priceableType = form.type === 1 || form.type === 2
  // Gate every price-derived note on the CURRENT form inputs (not just on the
  // cached priceInfo) — keepPreviousData keeps the last result alive after the
  // dialog is cancelled, so without this the note lingers on a fresh empty form.
  const hasPriceInputs = priceableType && form.IDreference > 0 && Number(form.quantite) > 0
  // The client is part of the price: its tarif mode on this (référence × coloris)
  // may be a negotiated contract or a fixed coefficient rather than the standard
  // grid. It also decides whether the line is sellable at all — hence the query
  // runs as soon as a reference is picked, WITHOUT waiting for a quantity, so an
  // expired contract is announced before the user types anything.
  const { data: priceInfo, isPlaceholderData: priceIsStale } = useQuery<LinePriceInfo>({
    // The order + line let a côte take the band of its molleton on the same order.
    queryKey: ['cc-line-price', commande.IDclient, commande.IDcommande_client, line?.IDligne_commande_client ?? 0,
      form.type, form.IDreference, form.IDcolori, debouncedQuantite, form.unite],
    queryFn: () => apiFetch(
      `/commandes-client/lookups/line-price?type=${form.type}&ref=${form.IDreference}&coloris=${form.IDcolori}`
      + `&quantite=${encodeURIComponent(debouncedQuantite)}&unite=${form.unite}&client=${commande.IDclient}`
      + `&commande=${commande.IDcommande_client}&ligne=${line?.IDligne_commande_client ?? 0}`,
    ),
    enabled: open && priceableType && form.IDreference > 0,
    // Keep the previous note/price visible while the next quantity recomputes, so
    // the dialog doesn't collapse-and-reflow vertically on every keystroke.
    placeholderData: keepPreviousData,
  })
  // Never block a save (or flash the red banner) on the PREVIOUS reference's
  // answer: keepPreviousData keeps it alive until the new one lands.
  const contratExpire = !priceIsStale && !!priceInfo?.blocked && priceableType && form.IDreference > 0
  // An existing line taken while the contract was still valid stays editable for
  // its date or its comment — only a commercial change (référence, coloris,
  // quantité, prix) is refused. Mirrors the API's own PUT guard.
  const commercialChanged = isNew || !line
    || form.type !== line.type
    || form.IDreference !== line.IDreference
    || form.IDcolori !== line.IDcolori
    || (Number(form.quantite) || 0) !== (Number(line.quantite) || 0)
    || Math.round((Number(form.prix) || 0) * 100) !== Math.round((Number(line.prix) || 0) * 100)
  const contratBlocksSave = contratExpire && commercialChanged

  // When locked and the tariff produced a price, push it into the form.
  useEffect(() => {
    if (!priceLocked) return
    if (priceInfo?.priceable && priceInfo.prix != null) {
      const next = String(priceInfo.destockage?.prix ?? priceInfo.prix)
      setForm((f) => (f.prix === next ? f : { ...f, prix: next }))
    }
  }, [priceLocked, priceInfo])

  // Price input is read-only while the tariff is actively driving it, and for
  // tariff-priced types whenever the user lacks the déverrouiller permission.
  const autoPriceActive = priceLocked && priceableType && !!priceInfo?.priceable && priceInfo.prix != null
  const priceReadOnly = autoPriceActive || (priceableType && !canUnlockPrice)

  // Reference lookups per type. Écru/fini are restricted to the references
  // assigned to this client in designation_client (the buyable catalogue);
  // divers are generic and stay unrestricted.
  const { data: refsEcru } = useQuery<RefEcru[]>({ queryKey: ['cc-refs-ecru', commande.IDclient], queryFn: () => apiFetch(`/commandes-client/lookups/refs-ecru?client=${commande.IDclient}`), enabled: open })
  const { data: refsFini } = useQuery<RefFini[]>({ queryKey: ['cc-refs-fini', commande.IDclient], queryFn: () => apiFetch(`/commandes-client/lookups/refs-fini?client=${commande.IDclient}`), enabled: open })
  // Divers refs come from the shared expéditions lookup — it's the only one
  // that exposes the sTypeVariation1/2 axis labels the variation pickers need.
  const { data: refsDivers } = useQuery<RefDivers[]>({
    queryKey: ['exp-divers-refs'],
    queryFn: () => apiFetch('/expeditions/divers/lookups/refs'),
    enabled: open && form.type === 3,
    staleTime: 5 * 60 * 1000,
  })
  const selRefDivers = (refsDivers ?? []).find((r) => r.IDref_divers === form.IDreference) ?? null
  // The unit is the article's, never picked (Vincent 2026-10-30): a tombé de métier by the Kg (API
  // lib/unite-ecru.ts) — Ml when sold by the metre to this client (#1355) —, a fini by the Ml unless the client's designation sells it by the Kg (Sigvaris,
  // #1253), a divers in the unit of its fiche (LIVA #1371, API lib/unite-divers.ts: order 3942 was
  // taken « 10 unité » of a PVC sold by the Kg). A line saved in another unit keeps the picker, so an
  // old line is never silently re-labelled.
  const uniteImposee: number | null = form.type === 1
    // An écru sold by the metre to this client is in Ml (LIVA #1355), else by the Kg.
    ? (form.IDreference > 0 ? (refsEcru?.find((r) => r.IDref_ecru === form.IDreference)?.unite_vente ?? 1) : 1)
    : form.type === 2 && form.IDreference > 0 ? (refsFini?.find((r) => r.IDref_fini === form.IDreference)?.unite_vente ?? null)
    // A divers reference without a unit (255 on a few archived ones) imposes nothing.
    : form.type === 3 && selRefDivers && UNITES_LIGNE.some((u) => u.id === selRefDivers.unite) ? selRefDivers.unite
    : null
  const uniteHeritee = !!line && line.type === form.type && line.IDreference === form.IDreference && line.unite !== uniteImposee
    // A divers reference still loading (or without a unit) has nothing to compare the line's unit with.
    && !(form.type === 3 && uniteImposee == null)
  useEffect(() => {
    if (uniteImposee != null && !uniteHeritee && form.unite !== uniteImposee) setForm((f) => ({ ...f, unite: uniteImposee }))
  }, [uniteImposee, uniteHeritee, form.unite])
  const { data: diversVariations } = useQuery<RefDiversVariation[]>({
    queryKey: ['exp-divers-vars', form.IDreference],
    queryFn: () => apiFetch(`/expeditions/divers/lookups/refs/${form.IDreference}/variations`),
    enabled: open && form.type === 3 && form.IDreference > 0,
    staleTime: 5 * 60 * 1000,
  })
  // niveau 1 ↔ sTypeVariation1 axis (0 = pre-axis legacy rows), niveau 2 ↔ axis 2.
  const diversVars1 = (diversVariations ?? []).filter((v) => v.niveau <= 1)
  const diversVars2 = (diversVariations ?? []).filter((v) => v.niveau === 2)

  // tarif_divers grid price for the exact (ref, v1, v2) combo — the endpoint
  // falls back (v1,0) → (0,0) → ref_divers.prix_unitaire, and returns 0 when the
  // reference has no tariff at all, which leaves the field free for manual entry.
  const { data: diversPrix } = useQuery<{ prix: number }>({
    queryKey: ['exp-divers-prix', form.IDreference, form.IDVariation1, form.IDVariation2],
    queryFn: () => apiFetch(
      `/expeditions/divers/lookups/prix?ref=${form.IDreference}&v1=${form.IDVariation1}&v2=${form.IDVariation2}`,
    ),
    enabled: open && form.type === 3 && form.IDreference > 0,
  })
  useEffect(() => {
    if (!open || form.type !== 3 || diversPrixTouched || !diversPrix) return
    const next = diversPrix.prix > 0 ? String(diversPrix.prix) : ''
    setForm((f) => (f.prix === next ? f : { ...f, prix: next }))
  }, [open, form.type, diversPrixTouched, diversPrix])

  // Coloris lookup for the selected ref (écru/fini only), narrowed to the
  // coloris THIS client buys on that reference (Clients › Gestion). A reference
  // can carry hundreds of coloris dyed for other customers — offering them all
  // is how a line ends up on a colour the client never ordered. `current` keeps
  // an existing line's coloris in the list even when it predates the catalogue.
  const currentColori = line?.IDcolori ?? 0
  const { data: coloriOptions } = useQuery<ColoriOption[]>({
    queryKey: ['cc-coloris', commande.IDclient, form.type, form.IDreference, currentColori],
    queryFn: async () => {
      const scope = `&client=${commande.IDclient}&current=${currentColori}`
      if (form.type === 1) {
        const rows = await apiFetch<{ IDcolori_ecru: number; reference: string; hors_catalogue?: boolean }[]>(
          `/commandes-client/lookups/colori-ecru?ref_ecru=${form.IDreference}${scope}`,
        )
        return rows.map((r) => ({ id: r.IDcolori_ecru, reference: r.reference, hors_catalogue: r.hors_catalogue }))
      }
      return apiFetch<ColoriOption[]>(`/commandes-client/lookups/colori-fini?ref_fini=${form.IDreference}${scope}`)
    },
    enabled: open && form.IDreference > 0 && (form.type === 1 || form.type === 2),
  })
  // The client's running études coloris on this reference (one line = one étude).
  const { data: etudeOptions } = useQuery<{ id: number; libelle: string; attente: AttenteEtude }[]>({
    queryKey: ['cc-etudes', commande.IDclient, form.IDreference, line?.IDligne_commande_client ?? 0],
    queryFn: () => apiFetch(`/commandes-client/lookups/etudes-coloris?client=${commande.IDclient}&ref_fini=${form.IDreference}&line=${line?.IDligne_commande_client ?? 0}`),
    enabled: open && form.type === 2 && form.IDreference > 0 && form.enEtude,
  })
  // Every option flagged = the client has no coloris registered on this ref, so
  // the full list is shown as a fallback rather than an empty picker.
  const coloriCatalogueVide = (coloriOptions ?? []).length > 0 && (coloriOptions ?? []).every((c) => c.hors_catalogue)

  const saveMut = useMutation({
    mutationFn: () => {
      const body = JSON.stringify({
        type: form.type,
        IDreference: form.IDreference,
        IDcolori: form.type === 2 && form.enEtude ? 0 : form.IDcolori,
        // In étude: the étude. With a coloris: keep the étude it came from only while that coloris stays.
        IDetude_col: form.type !== 2 ? 0
          : form.enEtude ? form.IDetude_col
          : line && line.IDcolori > 0 && form.IDcolori === line.IDcolori ? line.IDetude_col : 0,
        IDVariation1: form.type === 3 ? form.IDVariation1 : 0,
        IDVariation2: form.type === 3 ? form.IDVariation2 : 0,
        quantite: Number(form.quantite) || 0,
        unite: form.unite,
        prix: Number(form.prix) || 0,
        // In préparation the computed date is never stored: only a date the person picked. A divers line has
        // no computed date (#1362): whatever is in its field was typed.
        // A line waiting for its étude coloris takes no date (API 409 date_en_etude); one it already carries stays.
        date_livraison: sansDateEtude ? ''
          : form.date_livraison && (!commande.en_preparation || autreDate || form.type === 3) ? inputDateToHfsql(form.date_livraison) : '',
        ...(estReport ? { report: { motif: form.report_motif.trim(), imputable: form.report_imputable } } : {}),
        commentaire: form.commentaire,
        mode_livraison: form.mode_livraison,
      })
      return isNew
        ? apiFetch(`/commandes-client/${commande.IDcommande_client}/lignes`, { method: 'POST', body })
        : apiFetch(`/commandes-client/lignes/${line!.IDligne_commande_client}`, { method: 'PUT', body })
    },
    onSuccess: () => {
      // A band only moves with the quantity, the unit, the reference or the coloris.
      const moved = isNew || !line
        || form.type !== line.type
        || form.IDreference !== line.IDreference
        || form.IDcolori !== line.IDcolori
        || form.unite !== line.unite
        || (Number(form.quantite) || 0) !== (Number(line.quantite) || 0)
      const pairs: FiniPair[] = []
      if (moved) {
        if (form.type === 2) pairs.push({ IDref_fini: form.IDreference, IDcolori: form.IDcolori })
        if (line && line.type === 2 && (line.IDreference !== form.IDreference || line.IDcolori !== form.IDcolori || form.type !== 2)) {
          pairs.push({ IDref_fini: line.IDreference, IDcolori: line.IDcolori })
        }
      }
      onSuccess(pairs.filter((m) => m.IDref_fini > 0 && m.IDcolori > 0))
    },
    onError: (e: unknown) => {
      // The server's own French reason first (pieces reserved to the line
      // block a reference/coloris change, LIVA #1261). A bare 409 is the
      // contract guard (a stale form, or the contract lapsed between opening
      // the dialog and saving): restate it here.
      const status = (e as { status?: number } | null)?.status
      const serverMessage = (e as { body?: { message?: string } } | null)?.body?.message
      if (serverMessage) { setError(serverMessage); return }
      if (status === 409) {
        setError(priceInfo?.blocked_reason
          ?? 'Contrat expiré — cette référence n’est plus disponible tant qu’un nouveau contrat n’a pas été établi.')
        return
      }
      setError(e instanceof Error ? e.message : 'Erreur')
    },
  })

  const refOptions = form.type === 1
    ? (refsEcru ?? []).map((r) => ({ id: r.IDref_ecru, primary: r.reference }))
    : form.type === 2
      ? (refsFini ?? []).map((r) => ({ id: r.IDref_fini, primary: r.reference, secondary: r.designation }))
      // Archived divers refs stay hidden, except the one an existing line points at.
      : (refsDivers ?? [])
        .filter((r) => !r.archive || r.IDref_divers === (line?.IDreference ?? 0))
        .map((r) => ({ id: r.IDref_divers, primary: r.designation, secondary: r.unite_label || undefined }))

  const setType = (t: number) => {
    setDiversPrixTouched(false)
    setForm({ ...form, type: t, IDreference: 0, IDcolori: 0, IDVariation1: 0, IDVariation2: 0, unite: t === 1 ? 1 : t === 3 ? 4 : 3, enEtude: false, IDetude_col: 0 })
  }

  // D already given = an engagement (doctrine des délais §8): moving it is a report, with why and whom.
  const dateSaisie = form.date_livraison ? inputDateToHfsql(form.date_livraison) : ''
  // While the order is prepared the dates move freely: no engagement, no report (doctrine des délais §5 ter).
  const valide = !commande.en_preparation
  // Waiting for its étude coloris: no « Prête le » before the coloris is accepted (Vincent 2026-11-27).
  // A line that already carries a date (given before this rule) keeps its field and its reports.
  const sansDateEtude = form.type === 2 && form.enEtude && !(valide && line?.date_livraison)
  const estReport = valide && !isNew && !sansDateEtude && !!line?.date_livraison && dateSaisie !== line.date_livraison
  const engagement = valide ? (line?.delai_initial || line?.date_livraison || null) : null
  const ecartEngagement = engagement && dateSaisie ? joursEntre(engagement, dateSaisie) : 0

  // An expired contract makes the reference unsellable — same rule as the fiche
  // client, enforced again on the API (409 contrat_expire).
  const canSave = form.IDreference > 0 && Number(form.quantite) > 0 && !contratBlocksSave
    && (!estReport || (!!form.report_motif.trim() && !!form.report_imputable))
    && !(form.type === 2 && form.enEtude && !form.IDetude_col)

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-accent" />
            {isNew ? 'Nouvelle ligne' : 'Modifier la ligne'}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          {/* Type toggle */}
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Type</label>
            <div className="flex gap-1">
              {/* Écru / Fini only when the client's catalogue holds one (Vincent 2026-10-30); the line's own
                  type always stays, and divers is never catalogue-bound. */}
              {([{ t: 1, l: 'Écru' }, { t: 2, l: 'Fini' }, { t: 3, l: 'Divers' }] as const)
                .filter((o) => o.t === 3 || o.t === form.type || ((o.t === 1 ? refsEcru : refsFini)?.length ?? 0) > 0)
                .map((o) => (
                <button
                  key={o.t}
                  type="button"
                  onClick={() => setType(o.t)}
                  className={cn(
                    'flex-1 px-2 py-1.5 text-xs rounded-md transition-colors border',
                    form.type === o.t ? 'bg-accent text-accent-foreground border-accent shadow-sm font-medium' : 'border-input text-muted-foreground hover:bg-accent/10',
                  )}
                >
                  {o.l}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Référence</label>
            <SearchableCombobox<{ id: number; primary: string; secondary?: string }>
              options={refOptions}
              value={form.IDreference}
              onChange={(id) => {
                setDiversPrixTouched(false) // new combo → re-resolve the grid price
                setForm({ ...form, IDreference: id, IDcolori: 0, IDVariation1: 0, IDVariation2: 0, IDetude_col: 0 })
              }}
              getId={(r) => r.id}
              getPrimary={(r) => r.primary}
              getSecondary={(r) => r.secondary}
              placeholder="Choisir une référence"
            />
          </div>
          {form.type === 2 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-muted-foreground">Coloris</label>
                {/* A coloris still being studied: the line waits for its étude, not a fictive coloris. */}
                <div className="flex gap-1">
                  {([{ v: false, l: 'Choisi' }, { v: true, l: 'En étude' }] as const).map((o) => (
                    <button
                      key={o.l}
                      type="button"
                      onClick={() => setForm({ ...form, enEtude: o.v })}
                      className={cn(
                        'px-2 py-0.5 text-[11px] rounded-md transition-colors border',
                        form.enEtude === o.v ? 'bg-accent text-accent-foreground border-accent shadow-sm font-medium' : 'border-input text-muted-foreground hover:bg-accent/10',
                      )}
                    >
                      {o.l}
                    </button>
                  ))}
                </div>
              </div>
              {form.enEtude ? (
                <>
                  <PopoverSelect
                    options={(etudeOptions ?? []).map((e) => ({ id: e.id, primary: e.libelle || `Étude #${e.id}`, secondary: ATTENTE_ETUDE_LABEL[e.attente] }))}
                    value={form.IDetude_col}
                    onChange={(id) => setForm({ ...form, IDetude_col: id })}
                    disabled={!form.IDreference}
                    emptyLabel="— Choisir l’étude —"
                  />
                  {form.IDreference > 0 && etudeOptions && etudeOptions.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic">
                      Aucune étude en cours pour ce client sur cette référence — créez-la dans Finis › Études coloris.
                    </p>
                  ) : (
                    <p className="text-[11px] text-muted-foreground italic">
                      Le coloris s’inscrit sur la ligne quand le client accepte une soumission. Pas de délai à donner d’ici là.
                    </p>
                  )}
                </>
              ) : (
                <>
                  <PopoverSelect
                    options={(coloriOptions ?? []).map((c) => ({
                      id: c.id,
                      primary: c.reference,
                      secondary: c.hors_catalogue && !coloriCatalogueVide ? 'hors catalogue' : undefined,
                    }))}
                    value={form.IDcolori}
                    onChange={(id) => setForm({ ...form, IDcolori: id })}
                    disabled={!form.IDreference}
                    emptyLabel="— Choisir —"
                  />
                  {coloriCatalogueVide && (
                    <p className="text-[11px] text-muted-foreground italic">
                      Aucun coloris enregistré pour ce client sur cette référence — liste complète affichée.
                    </p>
                  )}
                </>
              )}
            </div>
          )}
          {form.type === 1 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Coloris</label>
              <PopoverSelect
                options={(coloriOptions ?? []).map((c) => ({
                  id: c.id,
                  primary: c.reference,
                  secondary: c.hors_catalogue && !coloriCatalogueVide ? 'hors catalogue' : undefined,
                }))}
                value={form.IDcolori}
                onChange={(id) => setForm({ ...form, IDcolori: id })}
                disabled={!form.IDreference}
                emptyLabel="— Choisir —"
              />
              {coloriCatalogueVide && (
                <p className="text-[11px] text-muted-foreground italic">
                  Aucun coloris enregistré pour ce client sur cette référence — liste complète affichée.
                </p>
              )}
            </div>
          )}
          {/* Expired contract: the negotiated prices are gone and the reference
              is not sellable until a new contract is signed. Never a silent
              fall back to the standard grid — that is exactly how an order left
              at the catalogue price a month after the contract lapsed. */}
          {contratExpire && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg border border-red-500/25 bg-red-500/10 text-red-700 text-xs font-medium">
              <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
              <span>
                {priceInfo?.blocked_reason}
                {!isNew && !commercialChanged && (
                  <> La ligne existante reste modifiable pour sa date et son commentaire.</>
                )}
              </span>
            </div>
          )}
          {/* Which grid priced this line — silence for the standard one, since
              that is the default the user already assumes. */}
          {!contratExpire && !priceIsStale && priceInfo?.tarif_mode === 'contrat' && (
            <p className="flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <FileSignature className="h-3.5 w-3.5 flex-shrink-0" />
              Prix contrat client{priceInfo.contrat_date_expiration ? ` — jusqu’au ${formatHfsqlDate(priceInfo.contrat_date_expiration)}` : ''}
            </p>
          )}
          {!contratExpire && !priceIsStale && priceInfo?.tarif_mode === 'coefficient' && priceInfo.coefficient > 0 && (
            <p className="flex items-center gap-1.5 text-xs font-medium text-sky-700">
              <Percent className="h-3.5 w-3.5 flex-shrink-0" />
              Tarif client — coefficient {priceInfo.coefficient} %
            </p>
          )}
          {/* Divers: the two variation axes narrow the catalog ref down to the
              exact article shipped — they key both the stock ledger and the
              expedition items, so a line without them can't be shipped. */}
          {form.type === 3 && form.IDreference > 0 && diversVars1.length > 0 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {selRefDivers && selRefDivers.sTypeVariation1 !== 'Aucun' ? selRefDivers.sTypeVariation1 : 'Variation'}
              </label>
              <PopoverSelect
                options={diversVars1.map((v) => ({ id: v.IDref_divers_variation, primary: v.designation }))}
                value={form.IDVariation1}
                onChange={(id) => { setDiversPrixTouched(false); setForm({ ...form, IDVariation1: id }) }}
                emptyLabel="— aucune —"
              />
            </div>
          )}
          {form.type === 3 && form.IDreference > 0 && diversVars2.length > 0 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {selRefDivers && selRefDivers.sTypeVariation2 !== 'Aucun' ? selRefDivers.sTypeVariation2 : 'Variation 2'}
              </label>
              <PopoverSelect
                options={diversVars2.map((v) => ({ id: v.IDref_divers_variation, primary: v.designation }))}
                value={form.IDVariation2}
                onChange={(id) => { setDiversPrixTouched(false); setForm({ ...form, IDVariation2: id }) }}
                emptyLabel="— aucune —"
              />
            </div>
          )}
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-1 space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Quantité</label>
              <input type="number" value={form.quantite} onChange={(e) => setForm({ ...form, quantite: e.target.value })} className={inputClass} />
            </div>
            <div className="col-span-1 space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Unité</label>
              {uniteHeritee ? (
                <PopoverSelect
                  // A divers line saved in another unit chooses between that unit and its reference's, no third one (#1371).
                  options={form.type === 3
                    ? UNITES_LIGNE.filter((u) => u.id === line?.unite || u.id === uniteImposee)
                    : UNITES_LIGNE.filter((u) => !(form.type === 1 && u.id === 3))}
                  value={form.unite}
                  onChange={(id) => setForm({ ...form, unite: id })}
                  hideEmpty
                />
              ) : (
                <div className="h-9 px-3 flex items-center rounded-md border border-dashed border-input bg-muted/40 text-sm"
                  title={form.type === 1 ? 'Un tombé de métier se vend au Kg'
                    : form.type === 3 ? 'L’unité de la référence (Divers › Références)'
                    : 'L’unité de vente de la désignation du client'}>
                  {/* A divers reference without a unit of its own leaves the line's as it is. */}
                  {UNITES_LIGNE.find((u) => u.id === (uniteImposee ?? (form.type === 3 && selRefDivers ? form.unite : 0)))?.primary ?? '—'}
                </div>
              )}
            </div>
            <div className="col-span-1 space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Prix (€)</label>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  value={form.prix}
                  onChange={(e) => {
                    if (form.type === 3) setDiversPrixTouched(true) // stop auto-filling from the grid
                    setForm({ ...form, prix: e.target.value })
                  }}
                  readOnly={priceReadOnly}
                  className={cn(inputClass, priceReadOnly && 'bg-zinc-100 text-muted-foreground cursor-not-allowed')}
                />
                {priceableType && canUnlockPrice && (
                  <button
                    type="button"
                    onClick={() => setPriceLocked((v) => !v)}
                    title={priceLocked ? 'Déverrouiller le prix (saisie manuelle)' : 'Verrouiller le prix (calcul automatique)'}
                    className={cn(
                      'flex-shrink-0 h-8 w-8 rounded-md border flex items-center justify-center transition-colors',
                      priceLocked ? 'border-accent/40 text-accent bg-accent/5 hover:bg-accent/10' : 'border-input text-muted-foreground hover:bg-zinc-100',
                    )}
                  >
                    {priceLocked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
            </div>
          </div>
          {/* Roll-count note (green when the quantity is a whole-roll multiple,
              amber when it overshoots a clean roll count). */}
          {hasPriceInputs && priceInfo?.priceable && (() => {
            const { nRolls, exact, cleanQty, unite_label } = priceInfo
            if (nRolls < 1) {
              return (
                <p className="text-xs font-medium text-amber-600 -mt-1">
                  Métrage — moins d’un rouleau
                </p>
              )
            }
            return (
              <p className={cn('text-xs font-medium -mt-1', exact ? 'text-green-600' : 'text-amber-600')}>
                {exact ? '' : '> '}{nRolls} Rouleau{nRolls > 1 ? 'x' : ''} ({fmtNum(cleanQty)} {unite_label})
              </p>
            )
          })()}
          {/* Rolls in déstockage reserved to the line: same gesture as the molleton's band below. */}
          {hasPriceInputs && !priceIsStale && priceInfo?.priceable && priceInfo.destockage && (() => {
            const d = priceInfo.destockage
            const canApply = !priceLocked && !prixEgaux(d.prix, Number(form.prix) || 0)
            const label = (
              <span>
                {d.nb} rouleau{d.nb > 1 ? 'x' : ''} en déstockage{d.remise ? ` à −${d.remise} %` : ''} : {fmtNum(d.prix, 2)} €
                {' '}au lieu de {fmtNum(priceInfo.prix ?? 0, 2)} €
              </span>
            )
            return canApply ? (
              <button
                type="button"
                onClick={() => setPriceLocked(true)}
                title="Remplacer le prix de la ligne par le prix remisé"
                className="-mt-1 w-full flex items-start gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1.5 text-left text-xs font-medium text-sky-700 hover:bg-sky-500/20 transition-colors"
              >
                <Percent className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                <span className="flex-1 min-w-0">
                  {label}
                  <span className="block mt-0.5 font-semibold underline underline-offset-2">Appliquer ce prix</span>
                </span>
              </button>
            ) : (
              <p className="flex items-start gap-1.5 text-xs font-medium text-sky-700 -mt-1">
                <Percent className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                {label}
              </p>
            )
          })()}
          {/* Associated ref (a côte): priced at its molleton's band on this order.
              An existing line opens with its saved price kept, so after the
              molleton changed the band price is not in the field yet: the note
              then becomes the way to apply it (LIVA #1218) — re-locking the
              price, which needs no déverrouiller permission since it is the
              tariff price, not a manual one. */}
          {hasPriceInputs && !priceIsStale && priceInfo?.priceable && priceInfo.palier_associe && (() => {
            const palier = priceInfo.palier_associe
            const label = (
              <span>
                Tarif au palier {palier.trancheRolls} rouleaux du molleton{' '}
                {palier.reference} ({palier.nRolls} rouleau
                {palier.nRolls > 1 ? 'x' : ''}, même coloris)
              </span>
            )
            // With déstockage rolls, the note above applies the price (this band included).
            const canApply = !priceLocked && priceInfo.prix != null && !priceInfo.destockage
              && Math.round(priceInfo.prix * 100) !== Math.round((Number(form.prix) || 0) * 100)
            if (!canApply) {
              return (
                <p className="flex items-start gap-1.5 text-xs font-medium text-sky-700 -mt-1">
                  <Link2 className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                  {label}
                </p>
              )
            }
            return (
              <button
                type="button"
                onClick={() => setPriceLocked(true)}
                title="Remplacer le prix de la ligne par le tarif au palier du molleton"
                className="-mt-1 w-full flex items-start gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1.5 text-left text-xs font-medium text-sky-700 hover:bg-sky-500/20 transition-colors"
              >
                <Link2 className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                <span className="flex-1 min-w-0">
                  {label}
                  <span className="block mt-0.5 font-semibold underline underline-offset-2">
                    Appliquer ce tarif ({fmtNum(priceInfo.prix!, 2)} €)
                  </span>
                </span>
              </button>
            )
          })()}
          {/* Commercial nudge: within 15% of the next (cheaper) tariff tranche —
              Tricobot suggests the employee propose the round-up to the customer. */}
          {hasPriceInputs && priceInfo?.priceable && !priceInfo.exact && priceInfo.nearNextTranche && priceInfo.nextTranchePrix != null && (() => {
            const saving = priceInfo.prix && priceInfo.prix > 0
              ? Math.round(((priceInfo.prix - priceInfo.nextTranchePrix!) / priceInfo.prix) * 100)
              : 0
            return (
              <div className="flex items-end gap-2 -mt-1">
                <img
                  src="/tricobot/tricobot-wave.png"
                  alt="Tricobot"
                  className="h-14 w-14 flex-shrink-0 object-contain"
                  draggable={false}
                />
                {/* Speech bubble — tail points at Tricobot */}
                <div className="relative flex-1 rounded-md border border-gold/50 bg-gold/10 px-2.5 py-2">
                  <div className="absolute -left-[5px] bottom-4 h-2.5 w-2.5 rotate-45 border-l border-b border-gold/50 bg-gold/10" />
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-700 mb-0.5 flex items-center gap-1">
                    <Sparkles className="h-3 w-3" />Tricobot
                  </p>
                  <p className="text-xs text-amber-900 leading-snug">
                    Plus que <b>{fmtNum(priceInfo.nextTrancheGapQty)} {priceInfo.unite_label}</b> pour atteindre{' '}
                    <b>{priceInfo.nextTrancheRolls} rouleaux</b> et passer à{' '}
                    <b>{fmtNum(priceInfo.nextTranchePrix!, 2)} €</b>/{priceInfo.unite_label}
                    {saving > 0 ? <> (<b>−{saving}%</b>)</> : null}.{' '}
                    <span className="text-amber-700">À proposer au client&nbsp;?</span>
                  </p>
                </div>
              </div>
            )
          })()}
          {/* ONE date per line, « Prête le » (doctrine des délais §5 bis). While the order is in préparation the
              line has no date to type: the card shows its earliest date (doctrine §5 ter) and the validation gives
              it. Once validated, the date is an engagement: moving it asks why and who it is due to (QS). How the
              order leaves is set once for the whole order, in Info › Expédition. */}
          {sansDateEtude && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Prête le</label>
              <div className="h-9 px-3 flex items-center rounded-md border border-dashed border-input bg-muted/40 text-sm text-muted-foreground italic">
                Après l’étude coloris
              </div>
            </div>
          )}
          {valide && !sansDateEtude && (
            <div className={cn('space-y-1', !PICKER_DATE && 'sm:w-1/2')}>
              <label className="text-xs font-medium text-muted-foreground cursor-pointer" title="Prête à expédier à cette date : notre engagement">Prête le</label>
              {/* Same dashed box as Info › Expédition and the préparation branch (Vincent 2026-11-02): the date
                  is read, « Changer » opens the calendar straight away (hidden date input under the link), the
                  engagement sits under it. Without showPicker (old browser) a plain date field. */}
              {PICKER_DATE ? (
                <div className={cn('px-3 flex items-center gap-2 rounded-md border border-dashed border-input bg-muted/40 text-sm',
                  engagement ? 'py-1.5' : 'h-9')}>
                  <div className="min-w-0 leading-tight">
                    {dateSaisie
                      ? <div>Le <span className="font-semibold tabular-nums">{formatHfsqlDate(dateSaisie)}</span></div>
                      : <div className="text-muted-foreground italic">Date à choisir</div>}
                    {engagement && (
                      <div className={cn('text-xs truncate', ecartEngagement > 0 ? 'text-amber-700' : 'text-muted-foreground')}>
                        Engagement {formatHfsqlDate(engagement)}{ecartEngagement !== 0 ? ` · ${ecartEngagement > 0 ? '+' : ''}${ecartEngagement} j` : ''}
                      </div>
                    )}
                  </div>
                  <span className="ml-auto relative flex items-center flex-shrink-0">
                    <input ref={preteLeRef} type="date" tabIndex={-1} aria-hidden value={form.date_livraison}
                      className="absolute inset-0 w-full h-full opacity-0 pointer-events-none"
                      onChange={(e) => { if (e.target.value) setForm({ ...form, date_livraison: e.target.value }) }} />
                    <button type="button"
                      onClick={() => { try { preteLeRef.current?.showPicker() } catch { /* no picker */ } }}
                      className="relative text-xs font-medium text-accent-blue hover:underline">
                      {dateSaisie ? 'Changer' : 'Choisir la date'}
                    </button>
                  </span>
                </div>
              ) : (
                <>
                  <input type="date" value={form.date_livraison} onChange={(e) => setForm({ ...form, date_livraison: e.target.value })} autoComplete="off" className={inputClass} />
                  {engagement && (
                    <p className={cn('text-[11px]', ecartEngagement > 0 ? 'text-amber-700' : 'text-muted-foreground')}>
                      Engagement {formatHfsqlDate(engagement)}{ecartEngagement !== 0 ? ` · ${ecartEngagement > 0 ? '+' : ''}${ecartEngagement} j` : ''}
                    </p>
                  )}
                </>
              )}
              {line?.au_plus_tot && !!dateSaisie && dateSaisie < line.au_plus_tot.date && (
                <Tooltip side="bottom" align="start" content={<DelaiLigneDetail auPlusTot={line.au_plus_tot} />}>
                  <p className="text-[11px] text-amber-700 cursor-pointer">Avant le délai au plus tôt ({formatHfsqlDate(line.au_plus_tot.date)})</p>
                </Tooltip>
              )}
            </div>
          )}
          {/* In préparation: the earliest date, computed as the line is typed (hover = the steps), and
              « Choisir une autre date »; the calendar opens on the earliest date but goes back to today (#1341: an
              urgency arranged with the partners, shown amber), the API refuses a past date (409 date_passee).
              Divers and lines waiting for an étude have none. */}
          {!valide && form.type !== 3 && !form.enEtude && (() => {
            const a = auPlusTotQ.data ?? null
            const plusTotIso = a ? `${a.date.slice(0, 4)}-${a.date.slice(4, 6)}-${a.date.slice(6, 8)}` : undefined
            const minIso = aujourdhuiIso()
            const avantPlusTot = !!a && autreDate && !!form.date_livraison && inputDateToHfsql(form.date_livraison) < a.date
            const plusTot = a ? (
              <Tooltip side="bottom" align="start" content={<DelaiLigneDetail auPlusTot={a} />}>
                <span className={cn(SOULIGNE_INFO, 'font-semibold tabular-nums')}>{formatHfsqlDate(a.date)}</span>
              </Tooltip>
            ) : null
            return (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Prête le</label>
                {/* One dashed box before and after the choice (Vincent 2026-10-30): the link opens the calendar
                    straight away (a hidden date input under it, starting at the earliest date); a picked date
                    shows in the box with its margin, × goes back to the earliest. Without showPicker (old
                    browser) the picked state falls back to a plain date field. */}
                {autreDate && !PICKER_DATE ? (
                  <>
                    <div className="flex items-center gap-1.5 sm:w-1/2">
                      <input type="date" value={form.date_livraison} min={minIso} autoComplete="off" className={cn(inputClass, avantPlusTot && 'border-amber-500')}
                        onChange={(e) => setForm({ ...form, date_livraison: e.target.value })} />
                      <Button type="button" variant="ghost" size="icon" className="h-9 w-9 flex-shrink-0" title="Revenir au délai au plus tôt"
                        onClick={() => { setAutreDate(false); setForm({ ...form, date_livraison: '' }) }}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                    {a && <p className="text-[11px] text-muted-foreground">Au plus tôt le {plusTot}</p>}
                  </>
                ) : (
                  <div className={cn('px-3 flex items-center gap-2 rounded-md border border-dashed border-input bg-muted/40 text-sm',
                    a && autreDate && form.date_livraison ? 'py-1.5' : 'h-9')}>
                    {!a ? <span className="text-muted-foreground italic">{auPlusTotQ.isFetching ? 'Calcul…' : 'Choisissez la référence et la quantité'}</span>
                      : autreDate && form.date_livraison ? (
                        // Two lines once a date is picked (Vincent 2026-10-30): the date, then what it is measured against.
                        <div className="min-w-0 leading-tight">
                          <div>Le <span className="font-semibold tabular-nums">{formatHfsqlDate(inputDateToHfsql(form.date_livraison))}</span></div>
                          <div className={cn('text-xs truncate', (a.marge ?? 0) < 0 ? 'text-amber-700' : 'text-muted-foreground')}>
                            Au plus tôt le {plusTot}
                            {a.marge == null ? '' : a.marge < 0 ? ` · ${-a.marge} j ouvrés trop tôt` : a.marge === 0 ? ' · sans marge' : ` · marge ${a.marge} j ouvré${a.marge > 1 ? 's' : ''}`}
                          </div>
                        </div>
                      ) : (<><span className="text-muted-foreground">Au plus tôt le</span>{plusTot}</>)}
                    {a && (
                      <span className="ml-auto relative flex items-center gap-1 flex-shrink-0">
                        <input ref={autreDateRef} type="date" tabIndex={-1} aria-hidden min={minIso}
                          value={autreDate && form.date_livraison ? form.date_livraison : (plusTotIso ?? '')}
                          className="absolute inset-0 w-full h-full opacity-0 pointer-events-none"
                          onChange={(e) => { if (e.target.value) { setAutreDate(true); setForm({ ...form, date_livraison: e.target.value }) } }} />
                        <button type="button"
                          onClick={() => {
                            try { if (PICKER_DATE) { autreDateRef.current?.showPicker(); return } } catch { /* fall back to the field */ }
                            setAutreDate(true); setForm({ ...form, date_livraison: form.date_livraison || plusTotIso || '' })
                          }}
                          className="relative text-xs font-medium text-accent-blue hover:underline">
                          {autreDate ? 'Changer' : 'Choisir une autre date'}
                        </button>
                        {autreDate && (
                          <button type="button" title="Revenir au délai au plus tôt"
                            onClick={() => { setAutreDate(false); setForm({ ...form, date_livraison: '' }) }}
                            className="relative h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-zinc-200/70">
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </span>
                    )}
                  </div>
                )}
                {avantPlusTot && (
                  <p className="text-[11px] text-amber-700">
                    Avant le délai au plus tôt : urgence à obtenir des sous-traitants.
                  </p>
                )}
              </div>
            )
          })()}
          {/* A divers line in préparation (#1362): no computed date, the person commits to one by hand. Same dashed
              box as the computed branch; never in the past (the API answers 409 date_passee too). */}
          {!valide && form.type === 3 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground" title="Prête à expédier à cette date : la validation en fait notre engagement">Prête le</label>
              {PICKER_DATE ? (
                <div className="h-9 px-3 flex items-center gap-2 rounded-md border border-dashed border-input bg-muted/40 text-sm">
                  {dateSaisie
                    ? <div>Le <span className="font-semibold tabular-nums">{formatHfsqlDate(dateSaisie)}</span></div>
                    : <span className="text-muted-foreground italic">Date à choisir</span>}
                  <span className="ml-auto relative flex items-center gap-1 flex-shrink-0">
                    <input ref={preteLeRef} type="date" tabIndex={-1} aria-hidden min={aujourdhuiIso()} value={form.date_livraison}
                      className="absolute inset-0 w-full h-full opacity-0 pointer-events-none"
                      onChange={(e) => { if (e.target.value) setForm({ ...form, date_livraison: e.target.value }) }} />
                    <button type="button"
                      onClick={() => { try { preteLeRef.current?.showPicker() } catch { /* no picker */ } }}
                      className="relative text-xs font-medium text-accent-blue hover:underline">
                      {dateSaisie ? 'Changer' : 'Choisir la date'}
                    </button>
                    {dateSaisie && (
                      <button type="button" title="Retirer la date"
                        onClick={() => setForm({ ...form, date_livraison: '' })}
                        className="relative h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-zinc-200/70">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </span>
                </div>
              ) : (
                <input type="date" min={aujourdhuiIso()} value={form.date_livraison} autoComplete="off" className={cn(inputClass, 'sm:w-1/2')}
                  onChange={(e) => setForm({ ...form, date_livraison: e.target.value })} />
              )}
            </div>
          )}
          {/* The line's départ (Vincent 2026-10-30, date exacte #1354): dès que prête by default, exactly on
              its date (an expedition date, never earlier), or when the client calls. */}
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Départ</label>
            <div className="flex gap-1">
              {DEPARTS_LIGNE.map((d) => (
                <button key={d.mode} type="button" title={d.aide} onClick={() => setForm({ ...form, mode_livraison: d.mode })}
                  className={cn('px-3 py-1 rounded-md text-xs font-medium border transition-colors',
                    form.mode_livraison === d.mode ? 'bg-accent text-accent-foreground border-accent' : 'bg-white border-input text-muted-foreground hover:text-foreground')}>
                  {d.label}
                </button>
              ))}
            </div>
          </div>
          {/* The first D given is the engagement: said, full width, when it is being given (new line, or a line without one). */}
          {valide && !line?.date_livraison && !!dateSaisie && (
            <p className="flex items-start gap-1.5 text-xs font-medium text-amber-700">
              <Info className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
              Cette date est un engagement : la modifier ensuite sera un report, compté dans la qualité de service Malterre s’il nous est dû.
            </p>
          )}
          {estReport && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-3 space-y-2">
              <p className="text-xs text-amber-800">
                La date du {formatHfsqlDate(line!.date_livraison!)} était un engagement : pourquoi change-t-elle, et à qui le report est-il dû ?
              </p>
              <div className="flex gap-1">
                {IMPUTABLES.map((i) => (
                  <button key={i.id} type="button" onClick={() => setForm({ ...form, report_imputable: i.id })}
                    className={cn('px-3 py-1 rounded-md text-xs font-medium border transition-colors',
                      form.report_imputable === i.id ? 'bg-accent text-accent-foreground border-accent' : 'bg-white border-input text-muted-foreground hover:text-foreground')}>
                    {i.label}
                  </button>
                ))}
              </div>
              <input value={form.report_motif} onChange={(e) => setForm({ ...form, report_motif: e.target.value })}
                placeholder="Motif du report (ex. : le client décale sa date, retard ennoblisseur…)"
                className="w-full h-8 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Commentaire</label>
            <textarea value={form.commentaire} onChange={(e) => setForm({ ...form, commentaire: e.target.value })} rows={2}
              className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y" />
          </div>
          {error && (
            <div className="flex items-start gap-1.5 text-xs text-destructive mt-3">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" /><span>{error}</span>
            </div>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose}>Annuler</Button>
          <Button onClick={() => saveMut.mutate()} disabled={!canSave || saveMut.isPending}>
            {saveMut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Right Panel: Sidebar with Tabs ─────────────────────

type SidebarTab = 'info' | 'adresses' | 'docs' | 'historique'

function DetailSidebar({
  commande, isLoading, isEditing,
  editDateCommande, onEditDateCommandeChange,
  editRefClient, onEditRefClientChange,
  editCommentaire, onEditCommentaireChange,
  editCommentaireInterne, onEditCommentaireInterneChange,
  editIDModePaiement, onEditIDModePaiementChange,
  editIDEcheance, onEditIDEcheanceChange,
  editRemise, onEditRemiseChange,
  editFraisPort, onEditFraisPortChange,
  editDonation, onEditDonationChange,
  editExpedition, onEditExpeditionChange,
  editIDAdresseFacturation, onEditIDAdresseFacturationChange,
  editIDAdresseLivraison, onEditIDAdresseLivraisonChange,
  onToggleEtat, isTogglingEtat,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  isEditing: boolean
  editDateCommande: string; onEditDateCommandeChange: (v: string) => void
  editRefClient: string; onEditRefClientChange: (v: string) => void
  editCommentaire: string; onEditCommentaireChange: (v: string) => void
  editCommentaireInterne: string; onEditCommentaireInterneChange: (v: string) => void
  editIDModePaiement: number; onEditIDModePaiementChange: (v: number) => void
  editIDEcheance: number; onEditIDEcheanceChange: (v: number) => void
  editRemise: string; onEditRemiseChange: (v: string) => void
  editFraisPort: string; onEditFraisPortChange: (v: string) => void
  editDonation: boolean; onEditDonationChange: (v: boolean) => void
  editExpedition: Expedition; onEditExpeditionChange: (v: Expedition) => void
  editIDAdresseFacturation: number; onEditIDAdresseFacturationChange: (v: number) => void
  editIDAdresseLivraison: number; onEditIDAdresseLivraisonChange: (v: number) => void
  onToggleEtat: () => void
  isTogglingEtat: boolean
}) {
  const [activeTab, setActiveTab] = useState<SidebarTab>('info')

  // These two enum lookups are also needed in VIEW mode to resolve the
  // IDmode_paiement / IDecheance labels (InfoTab). They're tiny + static, so load
  // them unconditionally — gating on isEditing left view mode showing "—" until the
  // user opened the editor (which is when the lookups were first fetched).
  const { data: modesPaiement } = useQuery<ModePaiement[]>({
    queryKey: ['cc-modes-paiement'],
    queryFn: () => apiFetch('/commandes-client/lookups/modes-paiement'),
  })
  const { data: echeances } = useQuery<Echeance[]>({
    queryKey: ['cc-echeances'],
    queryFn: () => apiFetch('/commandes-client/lookups/echeances'),
  })
  const { data: adresses } = useQuery<AdresseLookup[]>({
    // Own key: the avis editor shares 'cc-adresses' WITHOUT the placeholder.
    queryKey: ['cc-adresses', commande?.IDclient, 'a_definir'],
    queryFn: () => apiFetch(`/commandes-client/lookups/adresses?client=${commande?.IDclient}&a_definir=1`),
    enabled: isEditing && !!commande?.IDclient,
  })

  if (isLoading) return (
    <div className="w-96 flex-shrink-0 bg-muted/30 rounded-xl border p-4 space-y-4">
      <div className="flex gap-2">{[1, 2, 3].map((i) => <div key={i} className="h-8 flex-1 bg-muted animate-pulse rounded-md" />)}</div>
      {[1, 2, 3].map((i) => <div key={i} className="h-24 bg-muted animate-pulse rounded-lg" />)}
    </div>
  )
  if (!commande) return null

  const tabs: { key: SidebarTab; label: string; icon: React.ElementType }[] = [
    { key: 'info', label: 'Info', icon: Info },
    { key: 'adresses', label: 'Adresses', icon: MapPin },
    { key: 'docs', label: 'Docs', icon: FileText },
    { key: 'historique', label: 'Historique', icon: History },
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
          {activeTab === 'info' && (
            <InfoTab
              commande={commande} isEditing={isEditing}
              modesPaiement={modesPaiement ?? []} echeances={echeances ?? []}
              editDateCommande={editDateCommande} onEditDateCommandeChange={onEditDateCommandeChange}
              editRefClient={editRefClient} onEditRefClientChange={onEditRefClientChange}
              editCommentaire={editCommentaire} onEditCommentaireChange={onEditCommentaireChange}
              editCommentaireInterne={editCommentaireInterne} onEditCommentaireInterneChange={onEditCommentaireInterneChange}
              editIDModePaiement={editIDModePaiement} onEditIDModePaiementChange={onEditIDModePaiementChange}
              editIDEcheance={editIDEcheance} onEditIDEcheanceChange={onEditIDEcheanceChange}
              editRemise={editRemise} onEditRemiseChange={onEditRemiseChange}
              editFraisPort={editFraisPort} onEditFraisPortChange={onEditFraisPortChange}
              editDonation={editDonation} onEditDonationChange={onEditDonationChange}
              editExpedition={editExpedition} onEditExpeditionChange={onEditExpeditionChange}
            />
          )}
          {activeTab === 'adresses' && (
            <AdressesTab
              commande={commande} isEditing={isEditing} adresses={adresses ?? []}
              editIDAdresseFacturation={editIDAdresseFacturation} onEditIDAdresseFacturationChange={onEditIDAdresseFacturationChange}
              editIDAdresseLivraison={editIDAdresseLivraison} onEditIDAdresseLivraisonChange={onEditIDAdresseLivraisonChange}
            />
          )}
          {activeTab === 'docs' && <DocsTab commande={commande} isEditing={isEditing} />}
          {activeTab === 'historique' && <HistoriqueTab commandeId={commande.IDcommande_client} />}
        </div>
      </div>
      {commande.en_preparation
        ? <PreparationFooter commande={commande} disabled={isEditing} />
        : <StatusFooter etat={commande.est_soldee} onToggle={onToggleEtat} isToggling={isTogglingEtat} disabled={isEditing} />}
    </div>
  )
}

function StatusFooter({ etat, onToggle, isToggling, disabled }: { etat: number; onToggle: () => void; isToggling: boolean; disabled: boolean }) {
  // Closing/reopening is permission-gated — without it the pill is display-only.
  const canCloture = useHasPermission('cloture_commande_client')
  const isTerminee = etat === 1
  const Icon = isTerminee ? CheckCircle2 : Clock
  const label = isTerminee ? 'Terminée' : 'En cours'
  const actionLabel = isTerminee ? 'Rouvrir' : 'Clôturer'
  const ActionIcon = isTerminee ? Clock : CheckCircle2
  return (
    <div className={cn('flex-shrink-0 rounded-xl border shadow-sm overflow-hidden flex items-stretch h-11', isTerminee ? 'bg-success border-success' : 'bg-primary border-primary')}>
      <div className="flex items-center gap-2 px-3 flex-1 text-white min-w-0">
        <Icon className="h-4 w-4 flex-shrink-0" />
        <span className="text-sm font-bold uppercase tracking-wide truncate">{label}</span>
      </div>
      {canCloture && (
        <button
          type="button"
          onClick={onToggle}
          disabled={disabled || isToggling}
          title={isTerminee ? 'Marquer en cours' : 'Marquer terminée'}
          className="px-3.5 bg-white/15 hover:bg-white/25 active:bg-white/30 disabled:bg-white/5 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold border-l border-white/25 flex items-center gap-1.5 transition-colors"
        >
          <ActionIcon className="h-3.5 w-3.5" />{actionLabel}
        </button>
      )}
    </div>
  )
}

/** « En préparation » (doctrine des délais §5 ter): neutral pill on the list card; the red reason beside it
 *  says what to do (« Commande à préparer puis valider »). */
function PreparationPill({ className, children }: { className?: string; children?: React.ReactNode }) {
  return (
    <span title="Commande en préparation : lignes, matière et dates libres, rien ne part avant la validation"
      className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap border-dashed bg-white text-zinc-700 border-zinc-400', className)}>
      <ClipboardList className="h-3 w-3" />En préparation{children}
    </span>
  )
}

/** The footer while the order is prepared: its state + « Valider la commande », the only way out. Validation
 *  freezes every line's date as an engagement and opens partner orders, planning, confirmation, shipping. */
function PreparationFooter({ commande, disabled }: { commande: CommandeDetail; disabled: boolean }) {
  const queryClient = useQueryClient()
  const canEdit = useHasPermission('edit_commandes_client')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const mut = useMutation({
    mutationFn: () => apiFetch(`/commandes-client/${commande.IDcommande_client}/valider`, { method: 'POST' }),
    onSuccess: () => {
      setConfirmOpen(false)
      invalidateCommandeClientCaches(queryClient)
      queryClient.invalidateQueries({ queryKey: ['commande-client', commande.IDcommande_client] })
    },
  })
  return (
    <div className="flex-shrink-0 space-y-1.5">
      <ValiderCommandeDialog
        open={confirmOpen}
        commande={commande}
        isPending={mut.isPending}
        error={mut.error ? ((mut.error as any).body?.message ?? 'La validation a échoué') : null}
        onCancel={() => { setConfirmOpen(false); mut.reset() }}
        onConfirm={() => mut.mutate()}
      />
      <div className="rounded-xl border shadow-sm overflow-hidden flex items-stretch h-11 bg-zinc-600 border-zinc-600">
        <div className="flex items-center gap-2 px-3 flex-1 text-white min-w-0">
          <ClipboardList className="h-4 w-4 flex-shrink-0" />
          <span className="text-sm font-bold uppercase tracking-wide truncate">En préparation</span>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={disabled || mut.isPending}
            title={disabled ? 'Enregistrez d’abord vos modifications' : 'Valider la commande'}
            className="px-3.5 bg-white/15 hover:bg-white/25 active:bg-white/30 disabled:bg-white/5 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold border-l border-white/25 flex items-center gap-1.5 transition-colors"
          >
            {mut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}Valider la commande
          </button>
        )}
      </div>
    </div>
  )
}

/** Free matter a line could hold before its date is frozen (Vincent 2026-10-30): validating on a date
 *  computed without matter, then reserving, moves the engagement earlier and flatters the qualité de
 *  service. Read from the line drawer's own sources (Affectation pool, free écru, yarn lots + supplier
 *  orders); amber = something we could do now, never a block — waiting before ordering yarn is normal. */
function MatiereLibreAvertissement({ commandeId, ligne }: { commandeId: number; ligne: LigneCommande }) {
  const base = `/commandes-client/${commandeId}/lignes/${ligne.IDligne_commande_client}`
  const fini = ligne.type === 2
  const [pieces, ecru, fil] = useQueries({
    queries: [
      { queryKey: ['commande-client-pieces', commandeId, ligne.IDligne_commande_client], queryFn: () => apiFetch(base + '/pieces') as Promise<AffectationPayload>, staleTime: 0 },
      { queryKey: ['commande-client-enno-available', commandeId, ligne.IDligne_commande_client, 0], queryFn: () => apiFetch(base + '/supply/ennoblissement/available-rolls') as Promise<{ rolls: { poids: number | null; reserved_elsewhere: boolean; reserved_to_line: boolean }[] }>, staleTime: 0, enabled: fini },
      { queryKey: filLigneQueryKey(commandeId, ligne.IDligne_commande_client), queryFn: () => apiFetch(base + '/fil') as Promise<FilPayload>, staleTime: 0 },
    ],
  })
  if (pieces.isLoading || (fini && ecru.isLoading) || fil.isLoading) {
    return <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />Recherche de matière libre…</p>
  }
  const parts: string[] = []
  const dispo = pieces.data?.available ?? []
  if (dispo.length > 0) {
    const metrage = pieces.data?.dim === 'metrage'
    const total = dispo.reduce((s, r) => s + (Number(metrage ? r.metrage : r.poids) || 0), 0)
    const nom = fini ? 'rouleau' : 'pièce'
    parts.push(`${dispo.length} ${nom}${dispo.length > 1 ? 's' : ''} ${fini ? 'fini' : 'écru'}${dispo.length > 1 ? 's' : ''} (${fmtNum(total)} ${metrage ? 'Ml' : 'kg'})`)
  }
  const ecruLibre = (ecru.data?.rolls ?? []).filter((r) => !r.reserved_elsewhere && !r.reserved_to_line)
  if (fini && ecruLibre.length > 0) {
    const kg = ecruLibre.reduce((s, r) => s + (Number(r.poids) || 0), 0)
    parts.push(`${ecruLibre.length} pièce${ecruLibre.length > 1 ? 's' : ''} écru (${fmtNum(kg)} kg)`)
  }
  const yarns = (fil.data?.yarns ?? []).filter((y) => y.manque_kg > 0)
  const enStock = yarns.reduce((s, y) => s + y.lots.reduce((t, x) => t + Math.max(0, x.dispo), 0), 0)
  const enCommande = yarns.reduce((s, y) => s + y.commandes.reduce((t, c) => t + Math.max(0, c.libre), 0), 0)
  if (enStock >= 1) parts.push(`${fmtNum(enStock)} kg de fil en stock`)
  if (enCommande >= 1) parts.push(`${fmtNum(enCommande)} kg de fil en commande`)
  if (parts.length === 0) return null
  return (
    <p className="mt-1 flex items-start gap-1.5 text-xs text-amber-700">
      <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
      <span>Matière libre : {parts.join(' · ')}. Réservez-la d’abord, la date sera plus juste.</span>
    </p>
  )
}

/** The browser can open a date input's calendar from a click elsewhere (Chrome / Edge 99+, Firefox 101+). */
/** Today as a date-input value: the floor of every « Prête le » picker in préparation (#1341: a date before
 *  the earliest one is allowed, an urgency arranged with the partners; never in the past). */
function aujourdhuiIso(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const PICKER_DATE = typeof HTMLInputElement !== 'undefined' && 'showPicker' in HTMLInputElement.prototype

/** The pause before « Valider la commande »: the dates about to become engagements, read line by line,
 *  and what moving one costs afterwards (a report, counted in the qualité de service). */
function ValiderCommandeDialog({ open, commande, isPending, error, onCancel, onConfirm }: {
  open: boolean
  commande: CommandeDetail
  isPending: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const lignes = commande.lignes.filter((l) => l.statut?.etat !== 'expediee' && l.statut?.etat !== 'soldee')
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !isPending) onCancel() }}>
      <DialogContent className="max-w-lg p-0 border-0 bg-primary overflow-hidden max-h-[90dvh] flex flex-col">
        <BandeauDialog
          icon={CheckCircle2}
          titre={`Valider la commande ${commande.numero ?? ''}`}
          sousTitre={commande.client_nom ?? undefined}
          disabled={isPending}
          onClose={onCancel}
        />
        <div className="flex-1 min-h-0 overflow-y-auto bg-zinc-100 p-4 space-y-3 scrollbar-transparent">
          <p className="text-sm">Ces dates deviennent nos engagements envers le client :</p>
          <div className="rounded-lg border border-border/60 bg-card shadow-sm divide-y divide-border/60 max-h-72 overflow-y-auto scrollbar-transparent">
            {lignes.map((l) => {
              // Waiting for its étude coloris: validated without a date, it takes one once the coloris is accepted.
              const etude = attendEtude(l)
              const date = etude ? null : (l.date_livraison ?? l.au_plus_tot?.date ?? null)
              return (
                <div key={l.IDligne_commande_client} className="px-3 py-2 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate">
                    {[l.ref_label, etude ? `en étude : ${l.etude?.libelle || '—'}` : l.colori_reference].filter(Boolean).join(' - ') || 'Ligne'}
                    <span className="text-muted-foreground"> · {fmtNum(l.quantite)} {l.unite_label}</span>
                  </span>
                  {etude
                    ? <span className="flex-shrink-0 text-muted-foreground">après l’étude</span>
                    : date
                    ? <span className="flex-shrink-0 tabular-nums">prête le <span className="font-semibold">{formatHfsqlDate(date)}</span>{!l.date_livraison && <span className="text-muted-foreground"> (au plus tôt)</span>}</span>
                    : <span className="flex-shrink-0 text-red-600">sans date</span>}
                  </div>
                  {open && !etude && l.au_plus_tot?.sansMatiere && (l.type === 1 || l.type === 2) && (
                    <MatiereLibreAvertissement commandeId={commande.IDcommande_client} ligne={l} />
                  )}
                </div>
              )
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            Ensuite, déplacer une date sera un report (motif + responsable), compté dans la qualité de service Malterre.
          </p>
        </div>
        <div className="flex-shrink-0 rounded-b-lg border-t border-border/60 bg-zinc-200 px-4 py-3 flex items-center gap-2">
          {error && (
            <p className="min-w-0 flex items-start gap-1.5 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 flex-shrink-0 mt-px" />{error}
            </p>
          )}
          <div className="ml-auto flex gap-2 flex-shrink-0">
            <Button variant="outline" onClick={onCancel} disabled={isPending}>Annuler</Button>
            <Button onClick={onConfirm} disabled={isPending}>
              {isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />}
              Valider la commande
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Info: when the order was validated. One way: changing a date afterwards is a report, never a return to « En préparation ». */
function ValidationKV({ commande }: { commande: CommandeDetail }) {
  if (commande.en_preparation || !commande.validee_le) return null
  return <KV label="Validée le" value={`${new Date(commande.validee_le).toLocaleDateString('fr-FR')}${commande.validee_par ? `, ${commande.validee_par}` : ''}`} />
}

// ── Sidebar Tab: Info ──────────────────────────────────

/** The date every line still to ship shares (YYYYMMDD), '' when they differ or one has none. */
function dateCommune(lignes: LigneCommande[]): string {
  const ds = lignesADater(lignes).map((l) => l.date_livraison ?? '')
  return ds.length > 0 && ds[0] && ds.every((d) => d === ds[0]) ? ds[0] : ''
}

/** Info › Expédition (doctrine des délais §5 bis, revised by Vincent 2026-10-30): the order only says
 *  « Expédier toutes les lignes ensemble »; the départ (dès que prête / sur appel) is each line's, in its
 *  dialog. Ticking « ensemble » asks for ONE date, never
 *  before the latest earliest date of the lines, written on every line still to ship (API PUT
 *  …/:id/lignes-date with the option, Vincent 2026-10-30). On a validated order a line that had another
 *  date is a report: one why / whom for all. Unticking keeps the dates (they are engagements). */
const lignesAExpedier = (lignes: CommandeDetail['lignes']) =>
  lignes.filter((l) => l.statut?.etat !== 'expediee' && l.statut?.etat !== 'soldee')
/** …of which the ones a date can be written on: a line waiting for its étude coloris has none yet. */
function lignesADater(lignes: CommandeDetail['lignes']) {
  return lignesAExpedier(lignes).filter((l) => !sansDateEnEtude(l))
}

/** Shown only when it says something (Vincent 2026-10-30): in view mode when « ensemble » is ticked (the
 *  default, each line on its own, is already on every line); in edit mode when at least 2 lines are left
 *  to ship, or when the option is already ticked so it can still be unticked. */
function expeditionVisible(commande: CommandeDetail, isEditing: boolean, edit: Expedition): boolean {
  const cochee = !!commande.expedition_groupee
  if (!isEditing) return cochee
  return cochee || edit.groupee || lignesAExpedier(commande.lignes).length >= 2
}

function ExpeditionSection({ commande, isEditing, expedition, onChange }: {
  commande: CommandeDetail
  isEditing: boolean
  expedition: Expedition
  onChange: (e: Expedition) => void
}) {
  const queryClient = useQueryClient()
  // The lines a date is written on: one waiting for its étude coloris joins once its coloris is accepted.
  const restantes = lignesADater(commande.lignes)
  const enEtude = lignesAExpedier(commande.lignes).length - restantes.length
  const dates = restantes.map((l) => l.date_livraison).filter((d): d is string => !!d).sort()
  const sansDate = restantes.length - dates.length
  const commune = dateCommune(commande.lignes)
  // The latest of the lines' earliest dates: where the calendar opens. A common date before it is allowed
  // (#1341, an urgency arranged with the partners, amber), never one in the past.
  const plancher = restantes.map((l) => l.au_plus_tot?.date ?? '').filter(Boolean).sort().at(-1) ?? ''
  const plancherIso = plancher ? hfsqlDateToInput(plancher) : undefined
  const minIso = aujourdhuiIso()
  const pickerRef = useRef<HTMLInputElement>(null)
  // A date picked on a validated order that moves engagements: waits for its why / whom.
  const [enAttente, setEnAttente] = useState('')
  const [imputable, setImputable] = useState<'' | 'malterre' | 'client' | 'partenaire'>('')
  const [motif, setMotif] = useState('')
  const reportsPour = (d: string) => commande.en_preparation ? 0 : restantes.filter((l) => l.date_livraison && l.date_livraison !== d).length
  const reports = enAttente ? reportsPour(enAttente) : 0
  const mut = useMutation({
    mutationFn: (d: string) => apiFetch(`/commandes-client/${commande.IDcommande_client}/lignes-date`, {
      method: 'PUT',
      body: JSON.stringify({
        date: d,
        ligneIds: restantes.map((l) => l.IDligne_commande_client),
        groupee: true,
        ...(reportsPour(d) > 0 ? { report: { motif: motif.trim(), imputable } } : {}),
      }),
    }),
    onSuccess: () => {
      setEnAttente(''); setMotif(''); setImputable('')
      invalidateCommandeClientCaches(queryClient)
      queryClient.invalidateQueries({ queryKey: ['commande-client', commande.IDcommande_client] })
    },
  })
  const choisir = (iso: string) => {
    if (!iso) return
    const d = inputDateToHfsql(iso)
    if (d === commune) return
    if (reportsPour(d) > 0) setEnAttente(d)
    else mut.mutate(d)
  }

  const depart = expedition.groupee ? departCommande(commande.lignes) : null
  let pretes: React.ReactNode
  if (restantes.length === 0) pretes = enEtude > 0 ? 'Après l’étude coloris' : '—'
  else if (sansDate > 0 && commande.en_preparation) {
    // In préparation a line without a date reads its earliest date (the validation gives it), neutral.
    const eff = restantes.map((l) => l.date_livraison ?? l.au_plus_tot?.date ?? null)
    const d = eff.filter((x): x is string => !!x).sort()
    pretes = eff.some((x) => !x) || d.length === 0 ? `${sansDate} ligne${sansDate > 1 ? 's' : ''} sans date`
      : d[0] === d[d.length - 1] ? `Au plus tôt le ${formatHfsqlDate(d[0])}`
      : `Au plus tôt du ${formatHfsqlDate(d[0])} au ${formatHfsqlDate(d[d.length - 1])}`
  }
  else if (sansDate > 0) pretes = <span className="text-red-600">{sansDate} ligne{sansDate > 1 ? 's' : ''} sans date</span>
  else if (dates[0] === dates[dates.length - 1]) pretes = `Le ${formatHfsqlDate(dates[0])}`
  else pretes = `Du ${formatHfsqlDate(dates[0])} au ${formatHfsqlDate(dates[dates.length - 1])}`

  const affichee = enAttente || commune
  // Ticked but the lines do not share a date (a line added since, or the option just ticked): pick it.
  // A common date before a line's earliest one: allowed (#1341), said amber so the urgency is arranged.
  const aChoisir = expedition.groupee && restantes.length > 0 && !enAttente && (!commune || (!!plancher && commune < plancher))

  return (
    <div className={cn('p-3 rounded-lg border bg-card shadow-sm space-y-2', isEditing && editSectionClass)}>
      <p className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
        <Truck className="h-3.5 w-3.5" />Expédition
      </p>
      {isEditing ? (
        <>
          <div>
            <TogglePill label="Expédier toutes les lignes ensemble" checked={expedition.groupee} disabled={false}
              onChange={(v) => { onChange({ ...expedition, groupee: v }); if (!v) setEnAttente('') }} />
          </div>
          {expedition.groupee && restantes.length > 0 && (
            <div className="space-y-2">
              {/* One dashed box like the line's « Prête le »: the link opens the calendar straight away, starting at
                  the floor; the floor sits under the date, small and grey. */}
              <div className="px-3 py-1.5 flex items-center gap-2 rounded-md border border-dashed border-input bg-muted/40 text-sm">
                <div className="min-w-0 leading-tight">
                  {affichee
                    ? <div>Le <span className="font-semibold tabular-nums">{formatHfsqlDate(affichee)}</span></div>
                    : <div className="text-muted-foreground italic">Date commune à choisir</div>}
                  {plancher && <div className="text-xs text-muted-foreground truncate">Au plus tôt le {formatHfsqlDate(plancher)}</div>}
                </div>
                <span className="ml-auto relative flex items-center flex-shrink-0">
                  {PICKER_DATE ? (
                    <>
                      <input ref={pickerRef} type="date" tabIndex={-1} aria-hidden min={minIso}
                        value={affichee ? hfsqlDateToInput(affichee) : (plancherIso ?? '')}
                        className="absolute inset-0 w-full h-full opacity-0 pointer-events-none"
                        onChange={(e) => choisir(e.target.value)} />
                      <button type="button" disabled={mut.isPending}
                        onClick={() => { try { pickerRef.current?.showPicker() } catch { /* no picker */ } }}
                        className="relative text-xs font-medium text-accent-blue hover:underline disabled:opacity-50">
                        {mut.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : affichee ? 'Changer' : 'Choisir la date'}
                      </button>
                    </>
                  ) : (
                    <input type="date" min={minIso} value={affichee ? hfsqlDateToInput(affichee) : ''} disabled={mut.isPending}
                      onChange={(e) => choisir(e.target.value)}
                      className="h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
                  )}
                </span>
              </div>
              {aChoisir && (
                <p className="text-[11px] text-amber-700">
                  {!commune
                    ? 'Les lignes n’ont pas toutes la même date : choisissez la date commune.'
                    : `Avant le délai au plus tôt d’une ligne (${formatHfsqlDate(plancher)}) : urgence à obtenir des sous-traitants.`}
                </p>
              )}
              {reports > 0 && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/[0.06] p-2 space-y-1.5">
                  <p className="text-[11px] text-amber-800">
                    {reports} ligne{reports > 1 ? 's avaient' : ' avait'} une autre date : c’était un engagement. À qui le report est-il dû, et pourquoi ?
                  </p>
                  <div className="flex gap-1">
                    {IMPUTABLES.map((i) => (
                      <button key={i.id} type="button" onClick={() => setImputable(i.id)}
                        className={cn('px-2.5 py-0.5 rounded-md text-[11px] font-medium border transition-colors',
                          imputable === i.id ? 'bg-accent text-accent-foreground border-accent' : 'bg-white border-input text-muted-foreground hover:text-foreground')}>
                        {i.label}
                      </button>
                    ))}
                  </div>
                  <input value={motif} onChange={(e) => setMotif(e.target.value)} placeholder="Motif du report"
                    className="w-full h-7 px-2 text-xs rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
                  <div className="flex justify-end gap-1.5">
                    <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={mut.isPending}
                      onClick={() => { setEnAttente(''); setMotif(''); setImputable('') }}>Annuler</Button>
                    <Button variant="outline" size="sm" className="h-7 text-xs" disabled={!imputable || !motif.trim() || mut.isPending}
                      onClick={() => mut.mutate(enAttente)}>
                      {mut.isPending && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
                      Reporter {reports} ligne{reports > 1 ? 's' : ''}
                    </Button>
                  </div>
                </div>
              )}
              {mut.error && (
                <p className="flex items-center gap-1 text-[11px] text-destructive">
                  <AlertCircle className="h-3 w-3" />{(mut.error as any).body?.message ?? 'L’enregistrement a échoué'}
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-sm">{expedition.groupee ? phraseEnsemble(depart) : 'Chaque ligne part selon son départ'}</p>
          <KV label="Lignes prêtes" value={pretes} />
          {enEtude > 0 && restantes.length > 0 && <KV label="En étude coloris" value={`${enEtude} ligne${enEtude > 1 ? 's' : ''}, sans date`} />}
        </>
      )}
    </div>
  )
}

function InfoTab({
  commande, isEditing, modesPaiement, echeances,
  editDateCommande, onEditDateCommandeChange,
  editRefClient, onEditRefClientChange,
  editCommentaire, onEditCommentaireChange,
  editCommentaireInterne, onEditCommentaireInterneChange,
  editIDModePaiement, onEditIDModePaiementChange,
  editIDEcheance, onEditIDEcheanceChange,
  editRemise, onEditRemiseChange,
  editFraisPort, onEditFraisPortChange,
  editDonation, onEditDonationChange,
  editExpedition, onEditExpeditionChange,
}: {
  commande: CommandeDetail
  isEditing: boolean
  modesPaiement: ModePaiement[]
  echeances: Echeance[]
  editDateCommande: string; onEditDateCommandeChange: (v: string) => void
  editRefClient: string; onEditRefClientChange: (v: string) => void
  editCommentaire: string; onEditCommentaireChange: (v: string) => void
  editCommentaireInterne: string; onEditCommentaireInterneChange: (v: string) => void
  editIDModePaiement: number; onEditIDModePaiementChange: (v: number) => void
  editIDEcheance: number; onEditIDEcheanceChange: (v: number) => void
  editRemise: string; onEditRemiseChange: (v: string) => void
  editFraisPort: string; onEditFraisPortChange: (v: string) => void
  editDonation: boolean; onEditDonationChange: (v: boolean) => void
  editExpedition: Expedition; onEditExpeditionChange: (v: Expedition) => void
}) {
  const canMarkDonation = useHasPermission('donation_commande_client')
  const modeLabel = modesPaiement.find((m) => m.IDmode_paiement === commande.IDmode_paiement)?.libelle
  const echeanceLabel = echeances.find((e) => e.IDecheance === commande.IDecheance)?.libelle
  const smallInput = 'h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring text-right w-[120px]'
  return (
    <div className="space-y-3">
      {!isEditing && !commande.en_preparation && commande.est_soldee !== 1 && commande.donation !== 1 && (
        <TeintureGroupee commandeId={commande.IDcommande_client} />
      )}
      {commande.donation !== 1 && expeditionVisible(commande, isEditing, editExpedition) && (
        <ExpeditionSection commande={commande} isEditing={isEditing} expedition={isEditing ? editExpedition : expeditionDe(commande)}
          onChange={onEditExpeditionChange} />
      )}
      <div className={cn('p-3 rounded-lg border bg-card shadow-sm space-y-2', isEditing && editSectionClass)}>
        <KV label="Client" value={commande.client_nom || '—'} />
        <KV label="Date commande" value={isEditing ? (
          <input type="date" value={editDateCommande} onChange={(e) => onEditDateCommandeChange(e.target.value)}
            className="h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring text-right" />
        ) : (commande.date_commande ? formatHfsqlDate(commande.date_commande) : '—')} />
        {!isEditing && <ValidationKV commande={commande} />}
        {/* Réf. client carries long free text ("Commande 0006293 du 06/11/2025")
            — in edit mode the input flexes to all the width left of the label
            instead of the narrow fixed KV value slot. */}
        {isEditing ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground flex-shrink-0">Réf. client</span>
            <input type="text" value={editRefClient} onChange={(e) => onEditRefClientChange(e.target.value)}
              className="flex-1 min-w-0 h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring text-right" />
          </div>
        ) : (
          <KV label="Réf. client" value={commande.ref_client || '—'} />
        )}
        <KV label="Mode paiement" value={isEditing ? (
          <PopoverSelect size="sm" options={modesPaiement.map((m) => ({ id: m.IDmode_paiement, primary: m.libelle }))}
            value={editIDModePaiement} onChange={onEditIDModePaiementChange} emptyLabel="—" />
        ) : (modeLabel || '—')} />
        <KV label="Échéance" value={isEditing ? (
          <PopoverSelect size="sm" options={echeances.map((e) => ({ id: e.IDecheance, primary: e.libelle }))}
            value={editIDEcheance} onChange={onEditIDEcheanceChange} emptyLabel="—" />
        ) : (echeanceLabel || '—')} />
        <KV label="Remise (€)" value={isEditing ? (
          <input type="number" value={editRemise} onChange={(e) => onEditRemiseChange(e.target.value)} className={smallInput} />
        ) : (commande.remise ? fmtNum(commande.remise, 2) : '—')} />
        <KV label="Frais de port (€)" value={isEditing ? (
          <input type="number" value={editFraisPort} onChange={(e) => onEditFraisPortChange(e.target.value)} className={smallInput} />
        ) : (commande.frais_port ? fmtNum(commande.frais_port, 2) : '—')} />
        {/* Donation — material shipped from this order must never generate a
            proforma; the flag propagates to expeditions created from it.
            Visible only with the donation_commande_client permission.
            The flag rewires the whole order model (lignes ↔ donation pieces):
            on a normal commande the toggle disappears entirely as soon as a
            ligne exists (it comes back when they're all deleted); on a
            donation commande it stays visible but locks while stock pieces
            are still attached. Mirrors the API 409 guards. */}
        {canMarkDonation && (commande.donation === 1 || commande.lignes.length === 0) && (() => {
          const donationLocked = commande.donation === 1 && commande.nb_donation_pieces > 0
          return (
            <div className="pt-1">
              <TogglePill label="Donation" checked={isEditing ? editDonation : !!commande.donation}
                disabled={!isEditing || donationLocked} onChange={onEditDonationChange} />
              {isEditing && donationLocked && (
                <p className="text-[10px] text-muted-foreground mt-1">
                  Retirez d’abord les pièces en donation pour pouvoir désactiver.
                </p>
              )}
            </div>
          )
        })()}
      </div>

      <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && editSectionClass)}>
        <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5" />Commentaire
        </p>
        {isEditing ? (
          <textarea value={editCommentaire} onChange={(e) => onEditCommentaireChange(e.target.value)} rows={3}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y" />
        ) : commande.commentaire?.trim() ? (
          <p className="text-sm text-muted-foreground whitespace-pre-line">{commande.commentaire.trim()}</p>
        ) : (
          <p className="text-sm text-muted-foreground italic">Aucun commentaire</p>
        )}
      </div>

      <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && editSectionClass)}>
        <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5" />Journal
        </p>
        {isEditing ? (
          <textarea value={editCommentaireInterne} onChange={(e) => onEditCommentaireInterneChange(e.target.value)} rows={3}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y" />
        ) : commande.commentaire_interne?.trim() ? (
          <p className="text-sm text-muted-foreground whitespace-pre-line">{commande.commentaire_interne.trim()}</p>
        ) : (
          <p className="text-sm text-muted-foreground italic">Journal vide</p>
        )}
      </div>

      {commande.tombe_metier.length > 0 && (
        <div className="p-3 rounded-lg border bg-card shadow-sm">
          <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
            <TmRollIcon className="h-3.5 w-3.5" />Tombé de métier commandé
          </p>
          <div className="space-y-1.5">
            {commande.tombe_metier.map((t) => (
              <div key={`${t.IDref_ecru}|${t.coloris_label}`} className="flex items-center justify-between gap-2">
                <span className="text-sm">{t.ref_label}{t.coloris_label ? ` - ${t.coloris_label}` : ''}</span>
                <span className="text-sm font-semibold tabular-nums text-accent">{fmtNum(t.poids_kg, 1)} kg</span>
              </div>
            ))}
            {commande.tombe_metier.length > 1 && (
              <div className="flex items-center justify-between gap-2 pt-1.5 mt-0.5 border-t border-border/60">
                <span className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">Total</span>
                <span className="text-sm font-bold tabular-nums">
                  {fmtNum(commande.tombe_metier.reduce((s, t) => s + t.poids_kg, 0), 1)} kg
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Fiche client — customer-specific handling notes (client.commentaire),
          read-only here; edited from Clients › Gestion. */}
      {!!commande.client_fiche && (
        <div className="p-3 rounded-lg border bg-card shadow-sm">
          <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
            <ClipboardList className="h-3.5 w-3.5" />Fiche client
          </p>
          <p className="text-sm text-muted-foreground whitespace-pre-line">{commande.client_fiche}</p>
        </div>
      )}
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
  editIDAdresseFacturation: number; onEditIDAdresseFacturationChange: (v: number) => void
  editIDAdresseLivraison: number; onEditIDAdresseLivraisonChange: (v: number) => void
}) {
  return (
    <div className="space-y-3">
      <AdresseCard label="Facturation" adresse={commande.adresse_facturation} isEditing={isEditing}
        options={realAdresses(adresses)} selectedId={editIDAdresseFacturation} onSelect={onEditIDAdresseFacturationChange} />
      <AdresseCard label="Livraison" adresse={commande.adresse_livraison} isEditing={isEditing}
        options={livraisonAdresses(adresses)} selectedId={editIDAdresseLivraison} onSelect={onEditIDAdresseLivraisonChange} />
    </div>
  )
}

function AdresseCard({
  label, adresse, isEditing, options, selectedId, onSelect, plain = false,
}: {
  /** inside a form dialog: no edit-mode accent frame (everything there is editable) */
  plain?: boolean
  label: string
  adresse: AdresseLite | null
  isEditing: boolean
  options: AdresseLookup[]
  selectedId: number
  onSelect: (id: number) => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const displayAdresse: AdresseLite | null = isEditing ? (options.find((o) => o.IDadresse === selectedId) ?? adresse) : adresse
  return (
    <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && !plain && editSectionClass)}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5" />{label}</p>
        {isEditing && (
          <Button variant="outline" size="sm" className="h-6 px-2 text-[11px] gap-1" onClick={() => setPickerOpen(true)}>
            <Search className="h-3 w-3" />Choisir
          </Button>
        )}
      </div>
      {displayAdresse?.a_definir ? (
        <AdresseADefinirNotice hint="Adresse communiquée plus tard. Elle devra être choisie sur l'avis avant d'éditer le BL." />
      ) : displayAdresse ? (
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
      <AdressePickerDialog open={pickerOpen} onClose={() => setPickerOpen(false)} label={label}
        options={options} selectedId={selectedId} onSelect={(id) => { onSelect(id); setPickerOpen(false) }} />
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
          <DialogTitle className="flex items-center gap-2"><MapPin className="h-5 w-5 text-accent" />Choisir une adresse de {label.toLowerCase()}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto space-y-2 px-1">
          {options.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <MapPin className="h-10 w-10 mb-2 opacity-40" /><p className="text-sm">Aucune adresse disponible</p>
            </div>
          ) : options.map((a) => {
            const isSelected = a.IDadresse === selectedId
            return (
              <button
                key={a.IDadresse}
                type="button"
                onClick={() => onSelect(a.IDadresse)}
                className={cn('w-full text-left p-3 rounded-lg border transition-all',
                  a.a_definir && !isSelected && 'border-dashed',
                  isSelected ? 'border-accent bg-accent/5 ring-1 ring-accent' : 'border-border bg-card hover:border-accent/50 hover:bg-accent/[0.02]')}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {a.a_definir ? (
                      <>
                        <p className="font-medium text-sm flex items-center gap-1.5"><MapPinOff className="h-3.5 w-3.5 text-amber-600" />À définir</p>
                        <p className="text-xs text-muted-foreground mt-1">Adresse communiquée plus tard. Le BL et la demande de transport attendront qu'elle soit choisie sur l'avis.</p>
                      </>
                    ) : (<>
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-medium text-sm truncate">{a.nom || `Adresse #${a.IDadresse}`}</p>
                      {!!a.est_defaut_facturation && <Badge variant="outline" className="text-[10px] py-0">Facturation</Badge>}
                      {!!a.est_defaut_livraison && <Badge variant="outline" className="text-[10px] py-0">Livraison</Badge>}
                    </div>
                    <div className="text-xs text-muted-foreground mt-1 space-y-0.5">
                      {a.adresse1 && <p className="truncate">{a.adresse1}</p>}
                      {(a.cp || a.ville) && <p>{[a.cp, a.ville].filter(Boolean).join(' ')}</p>}
                      {a.pays && <p>{a.pays}</p>}
                    </div>
                    </>)}
                  </div>
                  {isSelected && <CheckCircle2 className="h-4 w-4 text-accent flex-shrink-0 mt-0.5" />}
                </div>
              </button>
            )
          })}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Annuler</Button></DialogFooter>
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
interface TypeDoc { IDtype_doc: number; nom: string }

// A facture from the facturation ledger auto-discovered via the expedition
// chain (commande → expedition → ligne_expedition → ligne_facture).
interface CommandeFactureRow {
  kind: 'def' | 'prov'
  id: number
  numero: number | null
  date: string | null
  type: number // 1 = facture, 2 = avoir
}

function factureLabel(f: CommandeFactureRow): string {
  const word = f.kind === 'prov' ? 'Proforma' : f.type === 2 ? 'Avoir' : 'Facture'
  return `${word} N°${f.numero ?? f.id}`
}

function DocsTab({ commande, isEditing }: { commande: CommandeDetail; isEditing: boolean }) {
  const queryClient = useQueryClient()
  const commandeId = commande.IDcommande_client
  const docsQueryKey = ['commande-client-docs', commandeId] as const

  const { data, isLoading, error } = useQuery<GedDocument[]>({
    queryKey: docsQueryKey,
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/documents`),
  })
  const { data: factures } = useQuery<CommandeFactureRow[]>({
    queryKey: ['commande-client-factures', commandeId],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/factures`),
  })

  const [viewFacture, setViewFacture] = useState<CommandeFactureRow | null>(null)
  const [viewDoc, setViewDoc] = useState<GedDocument | null>(null)
  const [editingDoc, setEditingDoc] = useState<GedDocument | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [deleteDocConfirm, setDeleteDocConfirm] = useState<GedDocument | null>(null)

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: docsQueryKey })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, commandeId])

  const deleteMut = useMutation({
    mutationFn: (idged: number) => apiFetch(`/commandes-client/${commandeId}/documents/${idged}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  })

  return (
    <>
      {isLoading && <div className="flex items-center justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-accent" /></div>}
      {!!error && (
        <div className="flex items-center gap-1.5 py-3 text-xs text-destructive"><AlertCircle className="h-3.5 w-3.5" /><span>Erreur de chargement</span></div>
      )}
      {!isLoading && !error && !data?.length && !factures?.length && (
        <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
          <FileText className="h-10 w-10 mb-3 opacity-40" />
          <p className="text-sm font-medium">Aucun document</p>
          <p className="text-[11px] mt-1 text-center">Les factures, bons de commande, confirmations et autres documents liés à cette commande apparaîtront ici.</p>
        </div>
      )}
      {!!factures?.length && (
        <div className="space-y-2">
          {factures.map((f) => (
            <div
              key={`${f.kind}-${f.id}`}
              onClick={() => setViewFacture(f)}
              className="group p-3 rounded-lg border bg-card shadow-sm cursor-pointer hover:border-accent/40 transition-colors"
            >
              <div className="flex items-center gap-2 min-w-0">
                <div className="h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0 bg-accent/10"><ReceiptText className="h-3.5 w-3.5 text-accent" /></div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium truncate">{factureLabel(f)}</p>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {f.kind === 'prov' ? 'Facture proforma' : f.type === 2 ? 'Avoir' : 'Facture définitive'}
                    {f.date && f.date.length === 8 ? ` · ${formatHfsqlDate(f.date)}` : ''}
                  </p>
                </div>
              </div>
            </div>
          ))}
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
                className={cn('group p-3 rounded-lg border bg-card shadow-sm cursor-pointer hover:border-accent/40 transition-colors', isEditing && editSectionClass)}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0 bg-amber-400/10"><FileText className="h-3.5 w-3.5 text-amber-600" /></div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium truncate" title={title}>{title}</p>
                    {!!doc.type_nom && <p className="text-[11px] text-muted-foreground truncate">{doc.type_nom}</p>}
                  </div>
                  {isEditing && (
                    <Button variant="ghost" size="icon"
                      className="h-6 w-6 text-destructive hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                      onClick={(e) => { e.stopPropagation(); setDeleteDocConfirm(doc) }} title="Supprimer">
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
        <Button variant="ghost" size="sm" className="w-full mt-2 text-muted-foreground hover:text-foreground" onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4 mr-1.5" />Ajouter un document
        </Button>
      )}

      <FactureViewDialog facture={viewFacture} onClose={() => setViewFacture(null)} />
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
        description={deleteDocConfirm ? `« ${deleteDocConfirm.nom?.trim() || `Document #${deleteDocConfirm.IDged}`} » sera supprimé définitivement.` : undefined}
        confirmLabel="Supprimer"
        isPending={deleteMut.isPending}
        onCancel={() => setDeleteDocConfirm(null)}
        onConfirm={() => { if (deleteDocConfirm) deleteMut.mutate(deleteDocConfirm.IDged, { onSuccess: () => setDeleteDocConfirm(null) }) }}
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
  const [idTypeDoc, setIdTypeDoc] = useState(0)
  const [commentaire, setCommentaire] = useState('')
  const [newFile, setNewFile] = useState<File | null>(null)
  const [newFileUrl, setNewFileUrl] = useState<string | null>(null)
  const [removeFichier, setRemoveFichier] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { data: typeDocs } = useQuery<TypeDoc[]>({
    queryKey: ['cc-types-doc'],
    queryFn: () => apiFetch('/commandes-client/lookups/type-doc'),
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
    if (!open && newFileUrl) { URL.revokeObjectURL(newFileUrl); setNewFileUrl(null) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const handleFilePick = (f: File) => {
    if (newFileUrl) URL.revokeObjectURL(newFileUrl)
    setNewFile(f); setNewFileUrl(URL.createObjectURL(f)); setRemoveFichier(false)
  }
  const handleRemoveFile = () => {
    if (newFileUrl) URL.revokeObjectURL(newFileUrl)
    setNewFile(null); setNewFileUrl(null); setRemoveFichier(true)
  }

  const handleSave = async () => {
    setError(null); setIsSaving(true)
    try {
      const formData = new FormData()
      formData.append('nom', nom)
      formData.append('commentaire', commentaire)
      formData.append('IDtype_doc', String(idTypeDoc))
      if (newFile) formData.append('fichier', newFile)
      if (removeFichier && !newFile) formData.append('remove_fichier', '1')
      const url = isNew
        ? `${API_URL}/commandes-client/${commandeId}/documents`
        : `${API_URL}/commandes-client/${commandeId}/documents/${doc!.IDged}`
      const res = await fetch(url, { method: isNew ? 'POST' : 'PUT', body: formData, credentials: 'include' })
      if (!res.ok) throw new Error((await res.text().catch(() => '')) || `HTTP ${res.status}`)
      onSuccess()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erreur inconnue'); setIsSaving(false)
    }
  }

  const previewUrl = newFileUrl ? newFileUrl
    : !isNew && !removeFichier && doc ? `${API_URL}/commandes-client/${commandeId}/documents/${doc.IDged}/fichier#view=FitH` : null

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-5xl h-[85vh] flex flex-col" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileText className="h-4 w-4 text-accent" />{isNew ? 'Ajouter un document' : 'Modifier le document'}</DialogTitle>
        </DialogHeader>
        <div className="flex-1 min-h-0 flex gap-4">
          <div className="w-80 flex-shrink-0 overflow-y-auto space-y-3 px-1">
            <LabeledInput label="Nom" value={nom} onChange={setNom} autoFocus />
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Type de document</label>
              <PopoverSelect options={(typeDocs ?? []).map((t) => ({ id: t.IDtype_doc, primary: t.nom }))}
                value={idTypeDoc} onChange={setIdTypeDoc} emptyLabel="— Aucun —" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Commentaire</label>
              <textarea value={commentaire} onChange={(e) => setCommentaire(e.target.value)} rows={4}
                className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y" />
            </div>
            {!!error && (
              <div className="flex items-start gap-1.5 text-xs text-destructive"><AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" /><span className="break-all">{error}</span></div>
            )}
          </div>
          <div className="flex-1 min-w-0 flex flex-col gap-2">
            <div className="flex-1 min-h-0 rounded-lg border border-border/60 bg-zinc-50 overflow-hidden">
              {previewUrl ? (
                <iframe src={previewUrl} className="w-full h-full" title="Document" />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground">
                  <FileText className="h-12 w-12 mb-2 opacity-30" /><p className="text-sm">Aucun fichier</p><p className="text-[11px]">Choisissez un fichier ci-dessous</p>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <label className="cursor-pointer">
                <input type="file" className="hidden"
                  onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFilePick(f) }} />
                <span className={cn(inputClass, 'inline-flex items-center gap-1.5 cursor-pointer hover:bg-accent/5 w-auto px-3')}>
                  <Upload className="h-3.5 w-3.5" />{newFile ? newFile.name : 'Choisir un fichier'}
                </span>
              </label>
              {(newFile || (!isNew && !removeFichier && doc)) && (
                <Button variant="ghost" size="sm" className="h-8 px-2" onClick={handleRemoveFile} title="Retirer le fichier"><X className="h-3.5 w-3.5" /></Button>
              )}
              <div className="flex items-center gap-2 ml-auto">
                <Button variant="outline" size="sm" onClick={onClose} disabled={isSaving}>Annuler</Button>
                <Button size="sm" onClick={handleSave} disabled={isSaving}>
                  {isSaving && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}<Save className="h-3.5 w-3.5 mr-1.5" />Enregistrer
                </Button>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function DocViewDialog({ commandeId, doc, onClose }: { commandeId: number; doc: GedDocument | null; onClose: () => void }) {
  const [fichierOk, setFichierOk] = useState<boolean | null>(null)
  useEffect(() => {
    if (!doc) { setFichierOk(null); return }
    setFichierOk(null)
    fetch(`${API_URL}/commandes-client/${commandeId}/documents/${doc.IDged}/fichier`, { method: 'HEAD', credentials: 'include' })
      .then((r) => setFichierOk(r.ok)).catch(() => setFichierOk(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.IDged, commandeId])
  if (!doc) return null
  return (
    <Dialog open={!!doc} onOpenChange={() => onClose()}>
      {fichierOk ? (
        <div className="relative z-50 w-[60vw] max-w-3xl h-[95vh]" onClick={(e) => e.stopPropagation()}>
          <iframe src={`${API_URL}/commandes-client/${commandeId}/documents/${doc.IDged}/fichier#view=FitH`} className="w-full h-full rounded-lg" title={doc.nom ?? 'Document'} />
        </div>
      ) : (
        <DialogContent className="max-w-sm" onClose={onClose}>
          <div className="flex items-center justify-center py-8 text-muted-foreground">
            <div className="text-center space-y-2">
              <FileText className="h-12 w-12 mx-auto opacity-30" />
              <p className="text-sm">{fichierOk === null ? 'Chargement...' : 'Aucun document attaché'}</p>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}

// Chrome-free viewer for an auto-discovered facture — the PDF is rendered on
// the fly by the facturation API, so no HEAD pre-check is needed.
function FactureViewDialog({ facture, onClose }: { facture: CommandeFactureRow | null; onClose: () => void }) {
  if (!facture) return null
  return (
    <Dialog open={!!facture} onOpenChange={() => onClose()}>
      <div className="relative z-50 w-[60vw] max-w-3xl h-[95vh]" onClick={(e) => e.stopPropagation()}>
        <iframe
          src={`${API_URL}/factures/${facture.kind}/${facture.id}/pdf#view=FitH`}
          className="w-full h-full rounded-lg"
          title={factureLabel(facture)}
        />
      </div>
    </Dialog>
  )
}

// ── Sidebar Tab: Historique ────────────────────────────

// kind 'legacy' = commande_client.envoyé_client flag set by the WinDev app —
// no date and no recipients are recorded there, only the fact it was sent.
interface HistoriqueEvent { kind: 'email' | 'legacy'; type_label: string; recipients: string[]; DATE: string }

function HistoriqueTab({ commandeId }: { commandeId: number }) {
  const { data, isLoading, error } = useQuery<HistoriqueEvent[]>({
    queryKey: ['commande-client-historique', commandeId],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/historique`),
  })
  if (isLoading) return <div className="flex items-center justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-accent" /></div>
  if (error) return <div className="flex items-center gap-1.5 py-3 text-xs text-destructive"><AlertCircle className="h-3.5 w-3.5" /><span>Erreur de chargement</span></div>
  if (!data?.length) return (
    <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
      <History className="h-10 w-10 mb-3 opacity-40" />
      <p className="text-sm font-medium">Aucun évènement</p>
      <p className="text-[11px] mt-1 text-center">Les envois d'emails liés à cette commande apparaîtront ici.</p>
    </div>
  )
  return (
    <div className="space-y-2">
      {data.map((ev, i) => (
        <div key={i} className="p-3 rounded-lg border bg-card shadow-sm">
          <div className="flex items-center gap-2">
            <div className={cn('h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0', ev.kind === 'legacy' ? 'bg-muted' : 'bg-accent/10')}>
              <AtSign className={cn('h-3.5 w-3.5', ev.kind === 'legacy' ? 'text-muted-foreground' : 'text-accent')} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium truncate">{ev.type_label}</p>
              <p className={cn('text-[11px] text-muted-foreground', ev.kind === 'legacy' && 'italic')}>
                {ev.kind === 'legacy' ? 'Envoyée depuis l\'ancienne application' : ev.DATE ? formatDateTime(ev.DATE) : ''}
              </p>
            </div>
          </div>
          {ev.recipients.length > 0 && (
            <p className="text-[11px] text-muted-foreground mt-1.5 ml-9 truncate" title={ev.recipients.join(', ')}>
              À : {ev.recipients.join(', ')}
            </p>
          )}
        </div>
      ))}
    </div>
  )
}

function formatDateTime(raw: string): string {
  // envoi_email.DATE is "YYYY-MM-DD HH:MM:SS.sss"
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
  if (!m) return raw
  return `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}`
}

// ── Create Dialog ──────────────────────────────────────

function CreateCommandeDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (newId: number) => void }) {
  const [clientId, setClientId] = useState(0)
  const [dateCommande, setDateCommande] = useState<string>(() => new Date().toISOString().slice(0, 10))
  const [refClient, setRefClient] = useState('')
  const [modePaiementId, setModePaiementId] = useState(0)
  const [echeanceId, setEcheanceId] = useState(0)
  const [adresseFactId, setAdresseFactId] = useState(0)
  const [adresseLivId, setAdresseLivId] = useState(0)

  const { data: clients } = useQuery<ClientLite[]>({ queryKey: ['cc-clients'], queryFn: () => apiFetch('/commandes-client/lookups/clients'), enabled: open })
  const { data: modesPaiement } = useQuery<ModePaiement[]>({ queryKey: ['cc-modes-paiement'], queryFn: () => apiFetch('/commandes-client/lookups/modes-paiement'), enabled: open })
  const { data: echeances } = useQuery<Echeance[]>({ queryKey: ['cc-echeances'], queryFn: () => apiFetch('/commandes-client/lookups/echeances'), enabled: open })
  const { data: adresses } = useQuery<AdresseLookup[]>({
    queryKey: ['cc-create-adresses', clientId],
    queryFn: () => apiFetch(`/commandes-client/lookups/adresses?client=${clientId}&a_definir=1`),
    enabled: open && clientId > 0,
  })

  useEffect(() => {
    if (!adresses) return
    // Defaults come from the client's own addresses — « À définir » is only
    // ever a deliberate pick.
    const own = realAdresses(adresses)
    const defaultFact = own.find((a) => a.est_defaut_facturation) ?? own.find((a) => a.est_defaut) ?? own[0]
    const defaultLiv = own.find((a) => a.est_defaut_livraison) ?? own.find((a) => a.est_defaut) ?? own[0]
    setAdresseFactId(defaultFact?.IDadresse ?? 0)
    setAdresseLivId(defaultLiv?.IDadresse ?? 0)
  }, [adresses])

  // Prefill payment fields from the selected client's sheet (client.IDmode_paiement
  // / IDecheance). Keyed on clientId so re-picking a client re-applies its defaults.
  useEffect(() => {
    if (clientId <= 0 || !clients) return
    const c = clients.find((x) => x.IDclient === clientId)
    if (!c) return
    setModePaiementId(c.IDmode_paiement ?? 0)
    setEcheanceId(c.IDecheance ?? 0)
  }, [clientId, clients])

  useEffect(() => {
    if (!open) {
      setClientId(0); setDateCommande(new Date().toISOString().slice(0, 10)); setRefClient('')
      setModePaiementId(0); setEcheanceId(0); setAdresseFactId(0); setAdresseLivId(0)
    }
  }, [open])

  const createMut = useMutation({
    mutationFn: () => apiFetch('/commandes-client', {
      method: 'POST',
      body: JSON.stringify({
        IDclient: clientId,
        date_commande: inputDateToHfsql(dateCommande),
        ref_client: refClient,
        IDmode_paiement: modePaiementId || 0,
        IDecheance: echeanceId || 0,
        IDadresse_facturation: adresseFactId || 0,
        IDadresse_livraison: adresseLivId || 0,
      }),
    }),
    onSuccess: (data: { IDcommande_client: number }) => onCreated(data.IDcommande_client),
  })

  const canSave = clientId > 0 && dateCommande.length > 0

  const facturation = realAdresses(adresses ?? []).find((a) => a.IDadresse === adresseFactId) ?? null
  const sectionTitle = 'text-[10px] font-semibold uppercase tracking-wide text-muted-foreground'

  // Two columns (Vincent 2026-10-29): the order on the left, its two addresses on the right shown WHOLE
  // (name, street lines, postcode + town, country), as on the Adresses tab — a truncated select hid the
  // very part that tells two addresses apart.
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-3xl w-[94vw]" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShoppingCart className="h-5 w-5 text-accent" />Nouvelle commande</DialogTitle>
        </DialogHeader>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="space-y-3">
            <p className={sectionTitle}>Commande</p>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Client</label>
              <SearchableCombobox<ClientLite>
                options={clients ?? []}
                value={clientId}
                onChange={setClientId}
                getId={(c) => c.IDclient}
                getPrimary={(c) => c.nom}
                placeholder="Choisir un client"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Date commande</label>
                <input type="date" value={dateCommande} onChange={(e) => setDateCommande(e.target.value)} className={cn(inputClass, 'h-9')} />
              </div>
              <LabeledInput label="Réf. client" value={refClient} onChange={setRefClient} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Mode paiement</label>
                <PopoverSelect options={(modesPaiement ?? []).map((m) => ({ id: m.IDmode_paiement, primary: m.libelle }))} value={modePaiementId} onChange={setModePaiementId} emptyLabel="—" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Échéance</label>
                <PopoverSelect options={(echeances ?? []).map((e) => ({ id: e.IDecheance, primary: e.libelle }))} value={echeanceId} onChange={setEcheanceId} emptyLabel="—" />
              </div>
            </div>
          </div>
          <div className="space-y-3">
            <p className={sectionTitle}>Adresses</p>
            {clientId > 0 ? (
              <>
                <div className="space-y-1">
                  <AdresseCard plain label="Facturation" adresse={facturation} isEditing
                    options={realAdresses(adresses ?? [])} selectedId={adresseFactId} onSelect={setAdresseFactId} />
                  {facturation && !facturation.pays?.trim() && (
                    <p className="text-[11px] text-amber-700 px-1">Adresse sans pays : à compléter sur la fiche client (TVA, mentions de la facture).</p>
                  )}
                </div>
                <AdresseCard plain label="Livraison" isEditing
                  adresse={livraisonAdresses(adresses ?? []).find((a) => a.IDadresse === adresseLivId) ?? null}
                  options={livraisonAdresses(adresses ?? [])} selectedId={adresseLivId} onSelect={setAdresseLivId} />
              </>
            ) : (
              <div className="rounded-lg border border-dashed border-border/70 bg-white/50 px-3 py-6 text-center text-xs text-muted-foreground italic">
                Choisissez d’abord le client : ses adresses par défaut se remplissent.
              </div>
            )}
          </div>
        </div>
        {createMut.error && (
          <p className="mt-3 flex items-center gap-1.5 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />{(createMut.error as any).body?.message ?? 'La création a échoué'}
          </p>
        )}
        <DialogFooter className="mt-5 items-center">
          {/* The new status, said when it applies (doctrine des délais §5 ter). */}
          <p className="mr-auto text-xs text-muted-foreground">Créée en préparation : rien ne part avant sa validation.</p>
          <Button variant="outline" onClick={onClose}>Annuler</Button>
          <Button onClick={() => createMut.mutate()} disabled={!canSave || createMut.isPending}>
            {createMut.isPending ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Création...</> : <><Save className="h-3.5 w-3.5 mr-1.5" />Créer</>}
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

// Same inline switch as the "Client interne" toggle in ClientsGestion.tsx.
function TogglePill({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-border/60 bg-white shadow-sm">
      <span className="text-xs font-medium">{label}</span>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={cn('relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          'disabled:opacity-60 disabled:cursor-not-allowed',
          checked ? 'bg-accent shadow-inner' : 'bg-zinc-300 hover:bg-zinc-400/80')}>
        <span className={cn('inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200 ease-out',
          checked ? 'translate-x-[18px]' : 'translate-x-0.5')} />
      </button>
    </div>
  )
}

function LabeledInput({ label, value, onChange, type = 'text', autoFocus }: { label: string; value: string; onChange: (v: string) => void; type?: string; autoFocus?: boolean }) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <input type={type} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} autoComplete="off" className={inputClass} />
    </div>
  )
}
