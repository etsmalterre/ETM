import { describe, expect, it } from 'vitest'
import { automateDef, automatesDe } from './catalog.js'
import { agentsDe } from '../agents/catalog.js'

// Each app's « Agents IA » menu lists only its own jobs (lib/agents/app-scope.ts).
describe('automates per app', () => {
  it('the pointage report emails are TRM’s, the others are ETM’s', () => {
    expect(automatesDe('trm').map((a) => a.slug).sort()).toEqual(['bilan-heures', 'departs-atelier', 'rapport-pointage'])
    expect(automatesDe('etm').map((a) => a.slug)).toEqual(['videosurveillance', 'taches-rouges', 'charge-ops'])
  })

  it('every entry is a tâche planifiée, no automate yet (2026-12-09)', () => {
    expect(automatesDe('etm', 'automate')).toEqual([])
    expect(automatesDe('expe', 'automate')).toEqual([])
    expect(automatesDe('etm', 'tache').map((a) => a.slug)).toEqual(['videosurveillance', 'taches-rouges', 'charge-ops'])
    expect(automatesDe('trm', 'automate')).toEqual([])
    expect(automatesDe('trm', 'tache').map((a) => a.slug).sort()).toEqual(['bilan-heures', 'departs-atelier', 'rapport-pointage'])
  })

  it('a slug of the other app is unknown to a mount, known to the engine', () => {
    expect(automateDef('rapport-pointage', 'etm')).toBeUndefined()
    expect(automateDef('rapport-pointage', 'trm')?.slug).toBe('rapport-pointage')
    expect(automateDef('rapport-pointage')?.slug).toBe('rapport-pointage')
  })

  it('every agent is ETM’s but Planning atelier, which is TRM’s', () => {
    expect(agentsDe('trm').map((a) => a.slug)).toEqual(['planning-atelier'])
    expect(agentsDe('etm').length).toBeGreaterThan(0)
  })
})
