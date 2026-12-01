import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiFetch, surEcriture } from './api'

// LIVA #1412: the bell and the menus' bubbles recount after every save — apiFetch tells them.
describe('surEcriture', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  function stub(ok: boolean) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(ok ? '{}' : '{"error":"x"}', { status: ok ? 200 : 409 })))
  }

  it('a successful write is told, a read is not', async () => {
    stub(true)
    const vus: string[] = []
    const stop = surEcriture((p) => vus.push(p))
    await apiFetch('/commandes-fil', { method: 'GET' })
    await apiFetch('/commandes-fil')
    await apiFetch('/commandes-fil/3', { method: 'PUT', body: '{}' })
    await apiFetch('/commandes-fil/3/lignes', { method: 'post', body: '{}' })
    stop()
    await apiFetch('/commandes-fil/3', { method: 'DELETE' })
    expect(vus).toEqual(['/commandes-fil/3', '/commandes-fil/3/lignes'])
  })

  it('a refused write is not told', async () => {
    stub(false)
    const vus: string[] = []
    const stop = surEcriture((p) => vus.push(p))
    await expect(apiFetch('/commandes-fil/3', { method: 'PUT', body: '{}' })).rejects.toThrow()
    stop()
    expect(vus).toEqual([])
  })
})
