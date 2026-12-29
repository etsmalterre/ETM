import { describe, it, expect } from 'vitest'
import { CONSOLE_PERMISSION_KEYS, CONSOLE_SCREEN_MENUS, cleMasque, cleMenu, cleOnglet, isConsoleKey, ouvre, ouvreMenu, ouvreOnglet, tousLesMenus } from './console-droits.js'

describe('Console Administration rights', () => {
  it('has the console sidebar menus, each with the entities it exists for', () => {
    expect(CONSOLE_SCREEN_MENUS.map((m) => m.id)).toEqual(['agents', 'automates', 'taches', 'charge', 'rh', 'compta', 'outils', 'inventaire', 'usine'])
    expect(CONSOLE_SCREEN_MENUS.find((m) => m.id === 'inventaire')!.screens.map((s) => s.label)).toEqual(['ETS Malterre'])
    expect(CONSOLE_SCREEN_MENUS.find((m) => m.id === 'rh')!.screens).toHaveLength(4)
    expect(cleMenu('rh')).toBe('screen_console_rh')
    expect(cleMasque('rh', 'trm_entretiens')).toBe('hide_console_rh_trm_entretiens')
    expect(tousLesMenus()).toHaveLength(9)
  })

  it('opens Usine, a menu of no entity, by its grant alone', () => {
    expect(CONSOLE_SCREEN_MENUS.find((m) => m.id === 'usine')!.screens).toEqual([])
    expect(isConsoleKey('screen_console_usine')).toBe(true)
    expect(ouvreMenu(new Set(['screen_console_usine']), 'usine')).toBe(true)
    expect(ouvreMenu(new Set(['screen_console_outils']), 'usine')).toBe(false)
    // No entity under it: nothing to hide, and no entity's section opens with it.
    expect(isConsoleKey('hide_console_usine_etm')).toBe(false)
    expect(ouvre(new Set(['screen_console_usine']), 'etm', 'outils')).toBe(false)
  })

  it('opens Comptabilité › Factures reçues per company, for whoever was given it', () => {
    const granted = new Set(['screen_console_compta', 'hide_console_compta_trm_factures'])
    expect(ouvre(granted, 'etm', 'compta_factures')).toBe(true)
    expect(ouvre(granted, 'trm', 'compta_factures')).toBe(false)
    expect(ouvre(granted, 'expe', 'compta_factures')).toBe(false)
    expect(ouvre(new Set(['screen_console_outils']), 'etm', 'compta_factures')).toBe(false)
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

  it('lists the fiche tabs as console permissions, never as screens', () => {
    expect(CONSOLE_SCREEN_MENUS.flatMap((m) => m.screens).some((s) => 'onglets' in s)).toBe(false)
    const trm = CONSOLE_PERMISSION_KEYS.filter((k) => k.category === 'RH › Tricotage Malterre › Employés')
    expect(trm.map((k) => k.key)).toEqual(['view_rh_trm_suivi', 'view_rh_trm_arrets', 'view_rh_trm_entretiens', 'view_rh_trm_contrat', 'view_rh_trm_documents'])
    expect(trm[0].label).toBe('Onglet « Suivi »')
    expect(cleOnglet('etm', 'documents')).toBe('view_rh_etm_documents')
    expect(isConsoleKey('view_rh_etm_documents')).toBe(true)
    expect(isConsoleKey('view_rh_trm_identite')).toBe(false)
    expect(isConsoleKey('hide_console_rh_trm_employes_suivi')).toBe(false)
  })

  it('opens a tab of a fiche when its permission is held, per company (Laetitia without Suivi nor Entretiens)', () => {
    const granted = new Set([
      'screen_console_rh',
      'view_rh_trm_arrets', 'view_rh_trm_contrat', 'view_rh_trm_documents',
      'view_rh_etm_suivi', 'view_rh_etm_entretiens',
    ])
    expect(ouvreOnglet(granted, 'trm', 'suivi')).toBe(false)
    expect(ouvreOnglet(granted, 'trm', 'entretiens')).toBe(false)
    expect(ouvreOnglet(granted, 'trm', 'arrets')).toBe(true)
    expect(ouvreOnglet(granted, 'trm', 'documents')).toBe(true)
    expect(ouvreOnglet(granted, 'etm', 'suivi')).toBe(true)
    expect(ouvreOnglet(granted, 'etm', 'entretiens')).toBe(true)
  })

  it('keeps the Entretiens tab behind RH › Entretiens, and every tab behind Employés', () => {
    const tous = ['view_rh_trm_suivi', 'view_rh_trm_entretiens']
    expect(ouvreOnglet(new Set(['screen_console_rh', 'hide_console_rh_trm_entretiens', ...tous]), 'trm', 'entretiens')).toBe(false)
    expect(ouvreOnglet(new Set(['screen_console_rh', 'hide_console_rh_trm_entretiens', ...tous]), 'trm', 'suivi')).toBe(true)
    expect(ouvreOnglet(new Set(['screen_console_rh', 'hide_console_rh_trm_employes', ...tous]), 'trm', 'suivi')).toBe(false)
    expect(ouvreOnglet(new Set(tous), 'trm', 'suivi')).toBe(false)
  })
})
