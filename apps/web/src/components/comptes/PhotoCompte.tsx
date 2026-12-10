// The round portrait of a person account: its RH fiche's photo (API
// lib/compte-photo.ts: the fiche linked to the account decides, else the photo
// stored before 2026-12-10), the initials in gold when there is none. Managed
// in RH only: nothing here changes it. `photoVersion` comes with the account
// (GET /comptes), so a list of cards asks only for the photos that exist.

import { useEffect, useState } from 'react'
import { API_URL } from '@/lib/api'
import { cn } from '@/lib/utils'

export function urlPhotoCompte(id: number, photoVersion: number): string {
  return `${API_URL}/user-profiles/users/${id}/photo?v=${photoVersion}`
}

export function PhotoCompte({ id, photoVersion, initiales, alt, className }: {
  id: number
  /** null = no photo: the initials. */
  photoVersion: number | null | undefined
  initiales: string
  alt?: string
  /** Size and text size, e.g. `h-8 w-8 text-xs`. */
  className?: string
}) {
  const [echec, setEchec] = useState(false)
  // A new photo (or another account) gets a fresh chance to load.
  useEffect(() => { setEchec(false) }, [id, photoVersion])

  if (photoVersion != null && !echec) {
    return (
      <img
        src={urlPhotoCompte(id, photoVersion)}
        alt={alt ?? ''}
        onError={() => setEchec(true)}
        className={cn('rounded-full object-cover flex-shrink-0 bg-zinc-200', className)}
      />
    )
  }
  return (
    <div className={cn('rounded-full bg-gold flex items-center justify-center text-gold-foreground font-bold flex-shrink-0', className)}>
      {initiales}
    </div>
  )
}
