import { describe, it, expect } from 'vitest'
import { CONSOLE_SCREEN_MENUS, cleMasque, cleMenu, isConsoleKey, ouvre, tousLesMenus } from './console-droits.js'

describe('Console Administration rights', () => {
  it('has the console sidebar menus, each with the entities it exists for', () => {
    expect(CONSOLE_SCREEN_MENUS.map((m) => m.id)).toEqual(['agents', 'automates', 'taches', 'charge', 'rh', 'outils', 'inventaire'])
    expect(CONSOLE_SCREEN_MENUS.find((m) => m.id === 'inventaire')!.screens.map((s) => s.label)).toEqual(['ETS Malterre'])
    expect(CONSOLE_SCREEN_MENUS.find((m) => m.id === 'rh')!.screens).toHaveLength(4)
    expect(cleMenu('rh')).toBe('screen_console_rh')
    expect(cleMasque('rh', 'trm_entretiens')).toBe('hide_console_rh_trm_entretiens')
    expect(tousLesMenus()).toHaveLength(7)
  })

  it('stores its own keys only', () => {
    expect(isConsoleKey('screen_console_agents')).toBe(true)
    expect(isConsoleKey('hide_console_agents_expe')).toBe(true)
    // An entity a menu does not have, and an ERP key.
    expect(isConsoleKey('hide_console_inventaire_trm')).toBe(false)
    expect(isConsoleKey('screen_rh')).toBe(false)
  })

  it('opens RH › Employés of Tricotage Malterre alone (Laetitia)', () => {
    const granted = new Set(['screen_console_rh', 'hide_console_rh_etm_employes', 'hide_console_rh_etm_entretiens', 'hide_console_rh_trm_entretiens'])
    expect(ouvre(granted, 'trm', 'rh_employes')).toBe(true)
    expect(ouvre(granted, 'trm', 'rh_entretiens')).toBe(false)
    expect(ouvre(granted, 'etm', 'rh_employes')).toBe(false)
    expect(ouvre(granted, 'trm', 'agents')).toBe(false)
    // An entity a menu does not have is never open.
    expect(ouvre(new Set(['screen_console_inventaire']), 'trm', 'inventaire')).toBe(false)
    expect(ouvre(new Set(['screen_console_inventaire']), 'etm', 'inventaire')).toBe(true)
  })
})
