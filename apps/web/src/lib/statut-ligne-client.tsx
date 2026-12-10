// Computed status of a client order line (API lib/statut-ligne-client.ts), shown on
// Clients › Commandes next to the free commentaire, which it replaces as a status
// (« soldé », « PAE », « en STT »… typed by hand). One hue per état; tricotage and
// ennoblisseur reuse the sous-traitant type hues (sst-type.tsx) so the line reads
// with the same colour as the subcontractor it is waiting on.
import type { ComponentType, ReactNode } from 'react'
import { Archive, CalendarCheck, CircleDashed, Droplets, Package, Factory, FlaskConical, PackageCheck, PackageOpen, Truck, CalendarClock, UserRound } from 'lucide-react'
import { cn } from '@/lib/utils'

export type EtatLigneClient = 'soldee' | 'expediee' | 'pae' | 'ennoblisseur' | 'tricotage' | 'attente_fil' | 'attente_stock' | 'planifiee' | 'a_lancer' | 'etude_client' | 'etude_labo' | 'etude_type'

export interface StatutLigneClient {
  etat: EtatLigneClient
  /** shipped share of the quantity (null when the quantity is 0) */
  part: number | null
  preuves: string[]
}

/** Mirror of the API's SEUIL_EXPEDIE: below it, a shipped share is shown on the pill. */
const SEUIL_EXPEDIE = 0.9

/** The statuses in ladder order, least advanced first: the search-bar tags of Clients › Commandes and
 *  Rapports › Commandes clients, and the report's sort on its Statut column. */
export const ORDRE_ETATS_LIGNE: EtatLigneClient[] = ['etude_type', 'etude_labo', 'etude_client', 'a_lancer', 'planifiee', 'attente_fil', 'attente_stock', 'tricotage', 'ennoblisseur', 'pae', 'expediee', 'soldee']

export const STATUT_LIGNE_META: Record<EtatLigneClient, { label: string; icon: ComponentType<{ className?: string }>; classes: string }> = {
  // À lancer still waiting for its étude coloris (API etatAffiche): at the dyer's lab, or submitted to the
  // client. Neutral: the line turns red only when the relance is due.
  etude_type: { label: 'Attente du type', icon: Package, classes: 'bg-white text-fuchsia-700 border-fuchsia-500/25' },
  etude_labo: { label: 'En étude', icon: FlaskConical, classes: 'bg-white text-fuchsia-700 border-fuchsia-500/25' },
  etude_client: { label: 'Attente client', icon: UserRound, classes: 'bg-white text-fuchsia-700 border-fuchsia-500/25' },
  a_lancer: { label: 'À lancer', icon: CircleDashed, classes: 'bg-zinc-100 text-zinc-700 border-zinc-300' },
  // À lancer held on purpose by its launch date still to come (API etatAffiche): neutral, nothing to do before it.
  planifiee: { label: 'Planifiée', icon: CalendarCheck, classes: 'bg-white text-indigo-700 border-indigo-500/25' },
  // Yarn reserved on a supplier order still to receive (API lib/reservation-fil.ts).
  attente_fil: { label: 'Attente fil', icon: CalendarClock, classes: 'bg-violet-500/10 text-violet-700 border-violet-500/25' },
  // A divers line still to ship whose stock on hand does not cover what is left (API etatAffiche): it waits
  // for its matter like « attente fil », same hue. Neutral until its date.
  attente_stock: { label: 'Attente stock', icon: PackageOpen, classes: 'bg-violet-500/10 text-violet-700 border-violet-500/25' },
  tricotage: { label: 'En tricotage', icon: Factory, classes: 'bg-amber-500/15 text-amber-800 border-amber-500/30' },
  ennoblisseur: { label: 'En ennoblissement', icon: Droplets, classes: 'bg-sky-500/10 text-sky-700 border-sky-500/25' },
  pae: { label: 'Prête à expédier', icon: PackageCheck, classes: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  expediee: { label: 'Expédiée', icon: Truck, classes: 'bg-green-600 text-white border-green-600' },
  soldee: { label: 'Soldée', icon: Archive, classes: 'bg-zinc-500 text-white border-zinc-500' },
}

export function StatutLignePill({ statut, className }: { statut: StatutLigneClient; className?: string }) {
  const meta = STATUT_LIGNE_META[statut.etat]
  const Icon = meta.icon
  const p = statut.part
  const partielle = p !== null && p > 0 && p < SEUIL_EXPEDIE
  const label = statut.etat === 'a_lancer' && partielle ? 'Reste à lancer' : meta.label
  const title = [meta.label, ...statut.preuves].join('\n')
  return (
    <span
      title={title}
      className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap', meta.classes, className)}
    >
      <Icon className="h-3 w-3" />
      {label}
      {partielle && <span className="opacity-75 tabular-nums">· {Math.round(p * 100)} % exp.</span>}
    </span>
  )
}

/** Where an order stands, on the same scale (API avancementCommande): its least advanced line
 *  still to deliver. Shown on the Clients › Commandes list cards. */
export function AvancementPill({ etat, className }: { etat: EtatLigneClient; className?: string }) {
  const meta = STATUT_LIGNE_META[etat]
  const Icon = meta.icon
  return (
    <span
      title={etat === 'expediee' || etat === 'soldee' ? meta.label : `Ligne la moins avancée : ${meta.label}`}
      className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap', meta.classes, className)}
    >
      <Icon className="h-3 w-3" />
      {meta.label}
    </span>
  )
}

/** A line status as a search tag of the Clients › Commandes list: the line pill's hue and icon,
 *  with room for the bar's remove cross. */
export function EtatLigneTag({ etat, children }: { etat: EtatLigneClient; children?: ReactNode }) {
  const meta = STATUT_LIGNE_META[etat]
  const Icon = meta.icon
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap', meta.classes)}>
      <Icon className="h-3 w-3" />
      {meta.label}
      {children}
    </span>
  )
}
