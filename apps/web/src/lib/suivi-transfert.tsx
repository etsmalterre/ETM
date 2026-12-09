// Where a bon de transfert stands in Expe, shown on Transferts › Rouleaux
// (Vincent 2026-12-02). The state is computed by the API from Expe's own facts
// (lib/expe-transport.ts `suiviBon`); ETM only reads it: no gesture and no red
// here, the transports are followed in Expe.

import type { ComponentType } from 'react'
import { CircleCheck, ClipboardList, PackageCheck, PackageOpen, Send, Truck } from 'lucide-react'
import { MD_UP, useMediaQuery } from '@/hooks/useMediaQuery'
import { cn } from '@/lib/utils'

export type EtatBon = 'a_faire_partir' | 'en_preparation' | 'pret_a_partir' | 'depart_demande' | 'en_transit' | 'livre'

export interface SuiviBon {
  etat: EtatBon
  /** Its transport in Expe, null while « à faire partir ». */
  idenvoi: number | null
  /** A pickup was asked: the bon can no longer change. */
  verrouille: boolean
  /** 'YYYY-MM-DD', the day its transport was made in Expe. */
  cree_le: string | null
  nb_racks: number | null
  /** 'YYYY-MM-DD' */
  enlevement_prevu: string | null
  livraison_prevue: string | null
  demande_le: string | null
  parti_le: string | null
  livre_le: string | null
}

/** The two lists of the screen, plus every bon (to find an old one). */
export type ListeTransferts = 'en_cours' | 'termines' | 'tous'

export const LISTES_TRANSFERTS: readonly { key: ListeTransferts; label: string; vide: string }[] = [
  { key: 'en_cours', label: 'En cours', vide: 'Aucun transfert en cours' },
  { key: 'termines', label: 'Terminés', vide: 'Aucun transfert terminé' },
  { key: 'tous', label: 'Tous', vide: 'Aucun transfert' },
]

/** Expe's own words, icons and colours for its steps (its `ETAPE_META`: the
 *  same step reads the same in both apps), plus « à faire partir » for a bon
 *  no transport carries yet. A state, never an action of ours: neither red nor
 *  amber (mps_designer §41). */
export const ETAT_BON: Record<EtatBon, { label: string; icon: ComponentType<{ className?: string }>; classes: string }> = {
  a_faire_partir: { label: 'À faire partir', icon: ClipboardList, classes: 'bg-white text-zinc-600 border-zinc-400' },
  en_preparation: { label: 'En préparation', icon: PackageOpen, classes: 'bg-zinc-500 text-white border-zinc-500' },
  pret_a_partir: { label: 'Prêt à partir', icon: PackageCheck, classes: 'bg-primary text-white border-primary' },
  depart_demande: { label: 'Départ demandé', icon: Send, classes: 'bg-accent-blue text-white border-accent-blue' },
  en_transit: { label: 'En transit', icon: Truck, classes: 'bg-teal text-white border-teal' },
  livre: { label: 'Livré', icon: CircleCheck, classes: 'bg-success text-white border-success' },
}

/** The five steps of a transport, in Expe's order. */
const ETAPES_TRANSPORT: readonly EtatBon[] = ['en_preparation', 'pret_a_partir', 'depart_demande', 'en_transit', 'livre']

/** '2026-12-04' → « 04/12/2026 ». */
export function jourFr(ymd: string | null): string {
  const m = ymd ? /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd) : null
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

/** Today in the browser's own day, 'YYYY-MM-DD'. */
export function aujourdHui(maintenant: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${maintenant.getFullYear()}-${p(maintenant.getMonth() + 1)}-${p(maintenant.getDate())}`
}

/** What is known of the bon's trip, in one line (the pill's hover). */
export function precisionSuivi(s: SuiviBon): string {
  switch (s.etat) {
    case 'a_faire_partir': return 'Dans aucun transport'
    case 'en_preparation': return 'Transport en préparation'
    case 'pret_a_partir': return 'Racks comptés'
    case 'depart_demande':
      return s.enlevement_prevu ? `Enlèvement prévu le ${jourFr(s.enlevement_prevu)}` : 'Enlèvement demandé au transporteur'
    case 'en_transit':
      return [
        s.parti_le ? `Parti le ${jourFr(s.parti_le)}` : 'Parti',
        s.livraison_prevue ? `livraison prévue le ${jourFr(s.livraison_prevue)}` : '',
      ].filter(Boolean).join(' · ')
    case 'livre': return s.livre_le ? `Livré le ${jourFr(s.livre_le)}` : 'Livré'
  }
}

export interface EtapeBon {
  cle: EtatBon
  label: string
  /** The date of a step reached, what is awaited for the next ones; '' when
   *  nothing is known. */
  legende: string
  avancement: 'passee' | 'atteinte' | 'a_venir'
}

/** The bon's trip step by step, as Expe's « Suivi » tells it: its five steps,
 *  with « à faire partir » ahead of them while no transport carries the bon.
 *  A planned day gone by is said in plain words, never in red: nothing here is
 *  ours to do. */
export function etapesBon(s: SuiviBon, aujourdhui: string = aujourdHui()): EtapeBon[] {
  const cles = s.etat === 'a_faire_partir' ? ['a_faire_partir' as const, ...ETAPES_TRANSPORT] : ETAPES_TRANSPORT
  const atteint = cles.indexOf(s.etat)
  const prevu = (quoi: string, jour: string, accord: string) =>
    `${quoi} le ${jourFr(jour)}${jour < aujourdhui ? `, ${accord}` : ''}`
  const legende = (cle: EtatBon): string => {
    switch (cle) {
      case 'a_faire_partir': return 'Dans aucun transport'
      case 'en_preparation': return s.cree_le ? `Transport créé le ${jourFr(s.cree_le)}` : ''
      case 'pret_a_partir': return s.nb_racks === 0 ? 'Sans rack' : s.nb_racks ? `${s.nb_racks} rack${s.nb_racks > 1 ? 's' : ''}` : ''
      case 'depart_demande': return s.demande_le ? `Demandé le ${jourFr(s.demande_le)}` : ''
      case 'en_transit':
        if (s.parti_le) return `Parti le ${jourFr(s.parti_le)}`
        return s.enlevement_prevu ? prevu('Enlèvement prévu', s.enlevement_prevu, 'dépassé') : ''
      case 'livre':
        if (s.livre_le) return `Livré le ${jourFr(s.livre_le)}`
        return s.livraison_prevue ? prevu('Livraison prévue', s.livraison_prevue, 'dépassée') : ''
    }
  }
  return cles.map((cle, i) => ({
    cle,
    label: ETAT_BON[cle].label,
    legende: legende(cle),
    avancement: i < atteint ? 'passee' : i === atteint ? 'atteinte' : 'a_venir',
  }))
}

/** The bon's state: `sm` on a list card, `md` in the detail header. */
export function SuiviBonPill({ suivi, size = 'sm', className }: { suivi: SuiviBon; size?: 'sm' | 'md'; className?: string }) {
  const meta = ETAT_BON[suivi.etat]
  return (
    <span
      title={`${precisionSuivi(suivi)}${suivi.verrouille ? ' · le bon ne peut plus être modifié' : ''}`}
      className={cn(
        'inline-flex items-center rounded-full border font-medium whitespace-nowrap cursor-pointer',
        size === 'sm' ? 'px-2 py-0 text-[10px]' : 'px-2.5 py-0.5 text-xs',
        meta.classes,
        className,
      )}
    >
      {meta.label}
    </span>
  )
}

/** One step's disc: the step reached in its colour, the ones behind it
 *  tinted (an opaque white under the tint, so the line never shows through),
 *  the ones ahead dashed. */
function DisqueEtape({ etape, className }: { etape: EtapeBon; className?: string }) {
  const meta = ETAT_BON[etape.cle]
  const Icon = meta.icon
  return (
    <span
      className={cn(
        'relative z-10 flex-shrink-0 rounded-full flex items-center justify-center border',
        etape.avancement === 'atteinte' ? meta.classes
          : etape.avancement === 'passee' ? 'bg-white text-primary border-primary/40'
          : 'bg-white text-muted-foreground/60 border-dashed border-border',
        className,
      )}
    >
      {etape.avancement === 'passee' && <span className="absolute inset-0 rounded-full bg-primary/10" aria-hidden />}
      <Icon className="relative h-4 w-4" />
    </span>
  )
}

const texteEtape = (e: EtapeBon) =>
  e.avancement === 'atteinte' ? 'font-semibold' : e.avancement === 'passee' ? 'font-medium' : 'text-muted-foreground'

/** « Prochaines étapes » of a bon, on top of its body: Expe's « Suivi » as
 *  Expe draws it, left to right (top to bottom on a phone, where five columns
 *  do not fit). Read-only: the transport is handled in Expe. */
export function ProchainesEtapesBon({ suivi, className }: { suivi: SuiviBon; className?: string }) {
  const etapes = etapesBon(suivi)
  const large = useMediaQuery(MD_UP)
  return (
    <div className={cn('rounded-lg border bg-card shadow-sm p-4', className)}>
      <div className="flex items-baseline justify-between gap-3 mb-4">
        <p className="text-sm font-semibold">Prochaines étapes</p>
        <p className="text-[11px] text-muted-foreground text-right">Suivi dans Expe{suivi.verrouille ? ' · bon non modifiable' : ''}</p>
      </div>
      {large ? (
        <ol className="flex items-start">
          {etapes.map((e, i) => (
            <li key={e.cle} className="flex-1 min-w-0 flex flex-col items-center text-center px-1 relative">
              {i > 0 && (
                <span className={cn('absolute top-4 right-1/2 w-full h-0.5 -translate-y-1/2', e.avancement === 'a_venir' ? 'bg-border' : 'bg-primary/60')} aria-hidden />
              )}
              <DisqueEtape etape={e} className="h-8 w-8" />
              <span className={cn('mt-2 text-xs', texteEtape(e))}>{e.label}</span>
              <span className="mt-0.5 text-[11px] text-muted-foreground leading-tight">{e.legende}</span>
            </li>
          ))}
        </ol>
      ) : (
        <ol>
          {etapes.map((e, i) => {
            const dernier = i === etapes.length - 1
            return (
              <li key={e.cle} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <DisqueEtape etape={e} className="h-8 w-8" />
                  {!dernier && <span className={cn('w-0.5 flex-1 min-h-3', e.avancement === 'passee' ? 'bg-primary/60' : 'bg-border')} aria-hidden />}
                </div>
                <div className={cn('min-w-0 flex-1 pt-1.5', !dernier && 'pb-3')}>
                  <p className={cn('text-sm leading-tight', texteEtape(e))}>{e.label}</p>
                  {e.legende && <p className="text-xs text-muted-foreground mt-0.5">{e.legende}</p>}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
