import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer, Truck, Package } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { API_URL } from '@/lib/api'

/** Print button of an avis d'expédition divers — a small menu with the two
 *  layouts of the same BL (mps_designer §42): the BL as sent to the client,
 *  and « 1 carton par page », one sheet taped on each parcel (LIVA #1418,
 *  Isabelle: the whole BL was printed once per carton). The emailed BL is
 *  always the compact one.
 *
 *  The menu is portalled and `position: fixed`: one trigger sits in a table
 *  cell inside a scrolling list, where an absolute popover would be clipped. */
export function ImprimerBlDivers({
  expeditionId,
  disabled,
  title = 'Imprimer',
  variant = 'outline',
  className = 'h-9 w-9',
  iconClassName = 'h-4 w-4',
}: {
  expeditionId: number
  disabled?: boolean
  title?: string
  variant?: 'outline' | 'ghost'
  className?: string
  iconClassName?: string
}) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Close on outside click and on any scroll or resize (the menu is fixed to
  // where the trigger was).
  useEffect(() => {
    if (!pos) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return
      setPos(null)
    }
    const close = () => setPos(null)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [pos])

  const toggle = () => {
    if (pos) { setPos(null); return }
    const r = triggerRef.current?.getBoundingClientRect()
    if (r) setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) })
  }

  const ouvrir = (parCarton: boolean) => {
    setPos(null)
    window.open(`${API_URL}/expeditions/divers/${expeditionId}/pdf${parCarton ? '?carton_par_page=1' : ''}`, '_blank')
  }

  const items = [
    { label: 'Bon de livraison', icon: Truck, parCarton: false },
    { label: '1 carton par page', icon: Package, parCarton: true },
  ]

  return (
    <>
      <Button
        ref={triggerRef}
        variant={variant}
        size="icon"
        className={className}
        title={title}
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); toggle() }}
      >
        <Printer className={iconClassName} />
      </Button>
      {pos && createPortal(
        <div
          ref={menuRef}
          style={{ position: 'fixed', top: pos.top, right: pos.right }}
          className="w-56 rounded-lg border bg-white shadow-lg overflow-hidden z-[100]"
          onClick={(e) => e.stopPropagation()}
        >
          {items.map((item) => {
            const ItemIcon = item.icon
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => ouvrir(item.parCarton)}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left text-foreground transition-colors hover:bg-zinc-100"
              >
                <ItemIcon className="h-4 w-4 text-muted-foreground" />
                {item.label}
              </button>
            )
          })}
        </div>,
        document.body,
      )}
    </>
  )
}
