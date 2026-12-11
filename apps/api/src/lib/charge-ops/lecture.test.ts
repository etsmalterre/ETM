import { describe, expect, it } from 'vitest'
import { indexerTriage } from './lecture.js'

const run = (id: string, mail: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
  id, createdAt, message: { id: mail, threadId: 't', de: '', sujet: '', date: createdAt }, resultat: { categories: ['qualite'] }, evaluation: null, ...extra,
})

describe('indexerTriage: the Triage runs as the series and the mail list read them', () => {
  it('each mail’s categories and the run they come from, corrected or not, as Agents IA marks it', () => {
    const t = indexerTriage([
      run('r1', 'm1', '2026-10-05T08:00:00.000Z'),
      run('r2', 'm2', '2026-10-06T08:00:00.000Z', { resultat: { categories: ['transport'] }, evaluation: { note: 'echec', commentaire: 'Un transport.', par: null, le: '' } }),
      // A correction withdrawn: back to the model's categories, no score left.
      run('r3', 'm3', '2026-10-07T08:00:00.000Z', { resultat: { categories: ['qualite'], corrections: [{}, {}] } }),
    ])
    expect(t.parMail.get('m2')).toEqual(['transport'])
    expect(t.runs.get('m1')).toEqual({ id: 'r1', corrige: false })
    expect(t.runs.get('m2')).toEqual({ id: 'r2', corrige: true })
    expect(t.runs.get('m3')).toEqual({ id: 'r3', corrige: false })
    expect(t.depuis).toBe('2026-10-05')
  })

  it('a triage that failed is no run; a mail triaged twice keeps its latest run', () => {
    const t = indexerTriage([
      run('e1', 'm1', '2026-10-05T08:00:00.000Z', { resultat: {} }),
      run('r1', 'm1', '2026-10-05T08:05:00.000Z'),
      run('e2', 'm2', '2026-10-05T09:00:00.000Z', { resultat: {} }),
    ])
    expect(t.runs.get('m1')).toEqual({ id: 'r1', corrige: false })
    expect(t.runs.has('m2')).toBe(false)
    expect(t.parMail.has('m2')).toBe(false)
    expect(t.depuis).toBe('2026-10-05')
  })

  it('a reprise moves the first day back to the first mail it sorted (received then, sorted today)', () => {
    const t = indexerTriage([
      run('r1', 'm1', '2026-12-11T17:20:00.000Z'),
      run('p1', 'm0', '2026-12-11T19:00:00.000Z', { source: 'reprise', message: { id: 'm0', threadId: 't', de: '', sujet: '', date: '2026-09-12T07:30:00.000Z' } }),
      // A live run keeps its own date, even if its mail is older.
      run('r2', 'm2', '2026-12-11T18:00:00.000Z', { message: { id: 'm2', threadId: 't', de: '', sujet: '', date: '2026-08-01T00:00:00.000Z' } }),
    ])
    expect(t.depuis).toBe('2026-09-12')
  })

  it('no run at all: nothing, and no first day', () => {
    expect(indexerTriage([])).toEqual({ parMail: new Map(), runs: new Map(), depuis: null })
  })
})
