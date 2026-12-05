import { StrictMode } from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useElementSize } from './useElementSize'

// jsdom has no ResizeObserver: a fake one that records what it watches and
// lets the test deliver a size.
class FauxObserver {
  static tous: FauxObserver[] = []
  cibles = new Set<Element>()
  constructor(private rappel: ResizeObserverCallback) {
    FauxObserver.tous.push(this)
  }
  observe(el: Element) {
    this.cibles.add(el)
  }
  unobserve(el: Element) {
    this.cibles.delete(el)
  }
  disconnect() {
    this.cibles.clear()
  }
  livrer(width: number, height: number) {
    for (const target of this.cibles) {
      this.rappel([{ target, contentRect: { width, height } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
  }
}

const actifs = () => FauxObserver.tous.filter((o) => o.cibles.size > 0)

function Boite({ visible = true }: { visible?: boolean }) {
  const [ref, size] = useElementSize<HTMLDivElement>()
  return visible ? <div ref={ref} data-testid="boite">{`${size.w}x${size.h}`}</div> : <span>vide</span>
}

describe('useElementSize', () => {
  beforeEach(() => {
    FauxObserver.tous = []
    vi.stubGlobal('ResizeObserver', FauxObserver)
  })
  afterEach(() => vi.unstubAllGlobals())

  // Dev runs under React.StrictMode, which runs each effect's cleanup once
  // right after mount WITHOUT calling the ref again: the hook's teardown used
  // to disconnect the observer for good, and no chart followed its card.
  it('still observes after StrictMode’s simulated unmount, with one observer', () => {
    const { getByTestId } = render(<StrictMode><Boite /></StrictMode>)
    expect(actifs()).toHaveLength(1)
    expect(actifs()[0].cibles.has(getByTestId('boite'))).toBe(true)
    act(() => actifs()[0].livrer(661.4, 240))
    expect(getByTestId('boite').textContent).toBe('661x240')
  })

  it('observes outside StrictMode too, and disconnects on a real unmount', () => {
    const { getByTestId, unmount } = render(<Boite />)
    expect(actifs()).toHaveLength(1)
    act(() => actifs()[0].livrer(300, 100))
    expect(getByTestId('boite').textContent).toBe('300x100')
    unmount()
    expect(actifs()).toHaveLength(0)
  })

  it('a target rendered later is observed when it appears, and released when it goes', () => {
    const { rerender, getByTestId } = render(<StrictMode><Boite visible={false} /></StrictMode>)
    expect(actifs()).toHaveLength(0)
    rerender(<StrictMode><Boite /></StrictMode>)
    expect(actifs()).toHaveLength(1)
    expect(actifs()[0].cibles.has(getByTestId('boite'))).toBe(true)
    rerender(<StrictMode><Boite visible={false} /></StrictMode>)
    expect(actifs()).toHaveLength(0)
  })
})
