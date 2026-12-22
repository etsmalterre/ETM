// What the open screen shows, for Tricobot (feature ia-general): a screen
// says which record is selected (« cette commande » = the one on screen), and
// Tricobot's window sends it with the question. Nothing else reads it.
//
// A screen calls `useSujetTricobot({ quoi, id, libelle, lecture })` with its
// selection (null when nothing is selected); the window reads it through
// `useSujetOuvert()`. `lecture` = the API address (under /api) that reads that
// record, one Tricobot is allowed to call.

import { useEffect, useSyncExternalStore } from 'react'

export interface SujetTricobot {
  /** What it is, in words: « commande client », « lot »… */
  quoi: string
  id: number | string
  /** How the screen names it: « N° 3978 · C2TEC ». */
  libelle?: string
  /** The API address that reads it: `/commandes-client/3978`. */
  lecture?: string
}

let sujet: SujetTricobot | null = null
const ecoutes = new Set<() => void>()

function publier(s: SujetTricobot | null) {
  sujet = s
  for (const f of ecoutes) f()
}

/** A screen publishes its selection; it is withdrawn when the screen closes. */
export function useSujetTricobot(s: SujetTricobot | null) {
  const cle = s ? JSON.stringify(s) : ''
  useEffect(() => {
    publier(s)
    return () => publier(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cle])
}

export function useSujetOuvert(): SujetTricobot | null {
  return useSyncExternalStore(
    (cb) => {
      ecoutes.add(cb)
      return () => ecoutes.delete(cb)
    },
    () => sujet,
  )
}
