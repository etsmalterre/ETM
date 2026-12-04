// RH: the company one is working on, chosen INSIDE each RH screen (Vincent,
// 2026-12-04: no header tab). Two choices and no « Toutes »: a new fiche and
// a new interview campaign must belong to one company. The choice is kept in
// the browser and shared by the RH screens: TRM picked on Employés, Entretiens
// opens on TRM.

import { useCallback, useState } from 'react'
import { cn } from '@/lib/utils'
import { SOCIETES_RH, type SocieteRh } from '@/lib/rh'

const CLE = 'rh-societe'
const DEFAUT: SocieteRh = 'etm'

function lire(): SocieteRh {
  try {
    const v = localStorage.getItem(CLE)
    return SOCIETES_RH.find((s) => s.code === v)?.code ?? DEFAUT
  } catch {
    return DEFAUT
  }
}

/** Set the shared choice from outside a screen: a link that opens another RH
 *  screen on a given company (Entretiens › « Fiche »). */
export function memoriserSociete(societe: SocieteRh): void {
  try { localStorage.setItem(CLE, societe) } catch { /* storage unavailable: the choice just isn't remembered */ }
}

export function useSocieteRh(): [SocieteRh, (s: SocieteRh) => void] {
  const [societe, setSociete] = useState<SocieteRh>(lire)
  const choisir = useCallback((s: SocieteRh) => {
    setSociete(s)
    memoriserSociete(s)
  }, [])
  return [societe, choisir]
}

/** The first row of an RH list's header band, above the search: what is
 *  searched, listed and created below belongs to the company picked here.
 *  A SCOPE, not the § 5 status filter (which sits under the search, in gold):
 *  drawn and placed like the one scope switch ETM already has, Tombé Métier ›
 *  Références' Circulaire / Rectiligne (`RefKindSwitch`), navy in a white box. */
export function SocieteChoix({ societe, onChange }: { societe: SocieteRh; onChange: (s: SocieteRh) => void }) {
  return (
    <div className="flex gap-1 rounded-md bg-white/70 p-0.5 border border-border/60" role="group" aria-label="Société">
      {SOCIETES_RH.map((s) => (
        <button
          key={s.code}
          type="button"
          aria-pressed={societe === s.code}
          onClick={() => { if (s.code !== societe) onChange(s.code) }}
          className={cn(
            'flex-1 px-2 py-1 text-xs rounded transition-colors',
            societe === s.code ? 'bg-primary text-primary-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
          )}
        >
          {s.nom}
        </button>
      ))}
    </div>
  )
}
