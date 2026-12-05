// Pixel size of a box, tracked with a ResizeObserver.
//
// Charts use it to draw at real size rather than scaling a viewBox: a scaled
// viewBox stretches strokes and text along with the card, so the same chart
// reads thin in a wide widget and heavy in a narrow one.
//
// ⚠️ Returns a CALLBACK ref, not a RefObject, and that is load-bearing. With a
// `useRef` + `useEffect([])` pair, a target rendered CONDITIONALLY
// (`{data && <div ref={…}>}`) is null on the mount the effect runs on, so the
// observer never attaches and the size stays {0,0} for good: the chart then
// silently never appears, because its own `w > 0 && h > 0` guard is false. A
// callback ref fires whenever the node attaches or detaches, so it works
// wherever the div is mounted. Consumers only spread it into `ref={…}`; none
// read `.current`.
//
// ⚠️ The observer must survive React.StrictMode (dev only, main.tsx). After
// mount, StrictMode runs each effect's cleanup then its setup again, but on
// React 18 it does NOT call the ref again: a teardown that only disconnects
// leaves the box unobserved for good, and a chart keeps its first width when
// its card changes size (seen 2026-12-05 on the console's Charge
// opérationnelle: a 661 px card around a 1380 px chart). So the hook remembers
// its node, and the effect's SETUP attaches again when the observer is gone.
// A production build never ran into it. Guard: useElementSize.test.tsx.

import { useCallback, useEffect, useRef, useState } from 'react'

export function useElementSize<T extends HTMLElement>() {
  const [size, setSize] = useState({ w: 0, h: 0 })
  const observerRef = useRef<ResizeObserver | null>(null)
  const nodeRef = useRef<T | null>(null)

  const detach = useCallback(() => {
    observerRef.current?.disconnect()
    observerRef.current = null
  }, [])

  const attach = useCallback((node: T) => {
    // Same size = same state: no render for a pass that changed nothing.
    const poser = (width: number, height: number) => {
      const w = Math.round(width)
      const h = Math.round(height)
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    const ro = new ResizeObserver(([entry]) => poser(entry.contentRect.width, entry.contentRect.height))
    ro.observe(node)
    observerRef.current = ro
    // Seed immediately: ResizeObserver delivers its first entry asynchronously,
    // and a chart guarding on a non-zero size would otherwise skip a paint.
    const r = node.getBoundingClientRect()
    poser(r.width, r.height)
  }, [])

  const ref = useCallback((node: T | null) => {
    nodeRef.current = node
    detach()
    if (node) attach(node)
  }, [attach, detach])

  // Detach on unmount: the callback ref covers node swaps, not teardown of the
  // component itself. The setup attaches again when a cleanup ran while the
  // node stayed in place (StrictMode's simulated unmount, see the top).
  useEffect(() => {
    if (nodeRef.current && !observerRef.current) attach(nodeRef.current)
    return detach
  }, [attach, detach])

  return [ref, size] as const
}
