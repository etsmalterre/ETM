import { describe, it, expect } from 'vitest'
import { CONSOLE_SCREEN_MENUS, cleEntite, cleMasque, isConsoleKey, ouvre, toutesLesEntites } from './console-droits.js'

describe('Console Administration rights', () => {
  it('derives its keys from the entities and their sections', () => {
    expect(cleEntite('trm')).toBe('screen_console_trm')
    expect(cleMasque('trm', 'rh_entretiens')).toBe('hide_console_trm_rh_entretiens')
    expect(toutesLesEntites()).toEqual(['screen_console_etm', 'screen_console_trm', 'screen_console_expe'])
    // The manifest's hrefs give the same keys as the ERPs' slug rule.
    expect(CONSOLE_SCREEN_MENUS.map((m) => m.href)).toEqual(['/console/etm', '/console/trm', '/console/expe'])
  })

  it('stores its own keys only', () => {
    expect(isConsoleKey('screen_console_etm')).toBe(true)
    expect(isConsoleKey('hide_console_expe_agents')).toBe(true)
    // A section an entity does not have, and an ERP key.
    expect(isConsoleKey('hide_console_expe_rh_employes')).toBe(false)
    expect(isConsoleKey('screen_rh')).toBe(false)
  })

  it('opens RH › Employés of Tricotage Malterre alone (Laetitia)', () => {
    const granted = new Set([
      'screen_console_trm',
      ...['agents', 'automates', 'taches', 'charge', 'rh_entretiens', 'outils'].map((s) => `hide_console_trm_${s}`),
    ])
    expect(ouvre(granted, 'trm', 'rh_employes')).toBe(true)
    expect(ouvre(granted, 'trm', 'rh_entretiens')).toBe(false)
    expect(ouvre(granted, 'trm', 'charge')).toBe(false)
    expect(ouvre(granted, 'etm', 'rh_employes')).toBe(false)
    // A section the entity does not have is never open.
    expect(ouvre(new Set(['screen_console_trm']), 'trm', 'inventaire')).toBe(false)
  })
})
