// A surface that takes files dragged from the desktop. The FIRST drag-and-drop
// of the apps (RH › Employés › « Contrat », Vincent 2026-12-04: « on peut
// glisser/déposer dans contrat »): a new pattern, not yet a rule of the design
// system. Three things it holds to:
// - a drop is one MORE way in, never the only one: the screen keeps its § 22
//   « Ajouter » button, and the drop goes through the very same checks;
// - while a file is dragged over it, the surface says what a drop will do
//   (`message`), in the look of an edit surface (gold dashed edge);
// - while it is mounted, a file dropped anywhere else on the page does
//   nothing: without it the browser leaves the app to open the file.
// `enabled` false (the screen is not in the mode where files are added): the
// surface still answers the drag, with `disabledMessage`, and takes nothing.

import { useEffect, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { cn } from '@/lib/utils'

const carriesFiles = (e: { dataTransfer: DataTransfer | null }) =>
  !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')

export function FileDropZone({ enabled = true, message, disabledMessage, onFiles, className, children }: {
  enabled?: boolean
  /** What a drop does, e.g. « Déposer pour ajouter aux contrats ». */
  message: string
  /** Shown instead while `enabled` is false; without it the drag shows nothing. */
  disabledMessage?: string
  onFiles: (files: File[]) => void
  className?: string
  children: React.ReactNode
}) {
  const [over, setOver] = useState(false)
  // dragenter / dragleave fire for every child crossed: only the balance tells
  // whether the pointer is still over the surface.
  const depth = useRef(0)

  // A file dropped beside the surface must not make the browser open it.
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      if (e.type === 'dragover' && e.dataTransfer) e.dataTransfer.dropEffect = 'none'
    }
    // A drag that ends anywhere (dropped elsewhere, cancelled) clears the surface.
    const clear = () => { depth.current = 0; setOver(false) }
    window.addEventListener('dragover', block)
    window.addEventListener('drop', block)
    window.addEventListener('drop', clear)
    window.addEventListener('dragend', clear)
    return () => {
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', block)
      window.removeEventListener('drop', clear)
      window.removeEventListener('dragend', clear)
    }
  }, [])

  const shown = over ? (enabled ? message : disabledMessage) : undefined

  return (
    <div
      className={cn('relative', className)}
      onDragEnter={(e) => {
        if (!carriesFiles(e)) return
        depth.current += 1
        setOver(true)
      }}
      onDragLeave={(e) => {
        if (!carriesFiles(e)) return
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setOver(false)
      }}
      onDragOver={(e) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        // Not reaching the window listener, which would refuse the drop.
        e.stopPropagation()
        e.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
      }}
      onDrop={(e) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        depth.current = 0
        setOver(false)
        const files = Array.from(e.dataTransfer.files)
        if (enabled && files.length) onFiles(files)
      }}
    >
      {children}
      {shown && (
        <div
          className={cn(
            'pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed bg-card/90 p-4 text-center',
            enabled ? 'border-accent/70 text-accent' : 'border-border text-muted-foreground',
          )}
        >
          {enabled && <Upload className="h-6 w-6" />}
          <p className="text-sm font-medium">{shown}</p>
        </div>
      )}
    </div>
  )
}
