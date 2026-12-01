import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./registre.js', () => ({ synchroniser: vi.fn(async () => {}) }))

const { assurerFrais, oublierApresEcriture, oublierReleves, relever } = await import('./releve.js')
import type { SourceRouge } from './sources.js'

/** A family whose relevé we resolve by hand, counting its reads. */
function famille(cle: string) {
  const lectures: Array<() => void> = []
  const source: SourceRouge = {
    id: 1, cle, cartes: true,
    relever: () => new Promise((resolve) => { lectures.push(() => resolve([])) }),
  }
  return { source, lectures }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => oublierReleves())

describe('relevé memo (#1412)', () => {
  it('a fresh relevé is reused within the minute', async () => {
    const { source, lectures } = famille('a')
    const p = assurerFrais([source]); await tick(); lectures[0](); await p
    await assurerFrais([source])
    expect(lectures).toHaveLength(1)
  })

  it('a write forgets it: the next read hits the list', async () => {
    const { source, lectures } = famille('b')
    const p = assurerFrais([source]); await tick(); lectures[0](); await p
    oublierReleves()
    const q = assurerFrais([source]); await tick()
    expect(lectures).toHaveLength(2)
    lectures[1](); await q
  })

  it('a relevé started before a write is neither joined nor taken as fresh', async () => {
    const { source, lectures } = famille('c')
    const avant = relever(source); await tick()
    oublierReleves() // the write lands while the old read runs
    const apres = relever(source); await tick()
    expect(lectures).toHaveLength(2) // not joined
    lectures[0](); await avant
    lectures[1](); await apres
    await assurerFrais([source]) // the second one, after the write, IS fresh
    expect(lectures).toHaveLength(2)
  })

  it('an old relevé finishing after the write does not mark the family fresh', async () => {
    const { source, lectures } = famille('d')
    const avant = relever(source); await tick()
    oublierReleves()
    lectures[0](); await avant
    const q = assurerFrais([source]); await tick()
    expect(lectures).toHaveLength(2)
    lectures[1](); await q
  })
})

describe('oublierApresEcriture', () => {
  function requete(method: string, url: string, statut: number) {
    const res = Object.assign(new EventEmitter(), { statusCode: statut, end: vi.fn(function (this: unknown) { return this }) })
    const next = vi.fn()
    oublierApresEcriture()({ method, originalUrl: url } as never, res as never, next)
    expect(next).toHaveBeenCalled()
    return res as unknown as { end: () => void }
  }

  async function frais(cle: string) {
    const f = famille(cle)
    const p = assurerFrais([f.source]); await tick(); f.lectures[0](); await p
    return f
  }

  async function estFrais(f: ReturnType<typeof famille>) {
    const n = f.lectures.length
    const p = assurerFrais([f.source]); await tick()
    const relu = f.lectures.length > n
    if (relu) f.lectures[n]()
    await p
    return !relu
  }

  it('a successful write forgets the memo before the response leaves', async () => {
    const f = await frais('e')
    requete('PUT', '/api/commandes-fil/12', 200).end()
    expect(await estFrais(f)).toBe(false)
  })

  it('a refused write, a read, or a write that moves no task keeps it', async () => {
    const f = await frais('f')
    requete('PUT', '/api/commandes-fil/12', 409).end()
    requete('GET', '/api/commandes-fil', 200).end()
    requete('PUT', '/api/user-profiles/3', 200).end()
    requete('POST', '/api/recorder/evenements', 200).end()
    expect(await estFrais(f)).toBe(true)
  })
})
