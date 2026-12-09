// What a member of the Console Administration may open in it (Vincent
// 2026-12-09). Until then, entering the console (membership 'admin',
// lib/console-acces.ts) opened every section, and RH alone had a lock, one
// grant for both companies in ETM's store. Laetitia needed RH › Employés of
// Tricotage Malterre alone, without Entretiens: the console now has its own
// store (table `permission`, app = 'admin') on the same two-axis model as the
// ERPs (lib/screen-keys.ts):
//
//   • a MENU is an ENTITY of the console (the sidebar's selector: ETS
//     Malterre, Tricotage Malterre, Expéditions), a GRANT: `screen_console_trm`;
//   • a SCREEN is one of its sections, a HIDE inside the granted entity:
//     `hide_console_trm_rh_entretiens`. RH counts as two screens, Employés
//     and Entretiens (the Entretiens tab of a fiche follows Entretiens).
//
// Unlike an ERP's screen keys, these are a security boundary: every console
// route checks them (exigerConsole's `section`, lib/console-acces.ts; RH per
// company, routes/rh.ts). The effective admin passes everywhere. Utilisateurs
// is the admin's alone and has no key. The writes inside a section keep their
// company's action keys (edit_agents_ia…, in that company's store).
// Drawn by the Console Administration in Utilisateurs › Écrans, sub-tab
// « Console Administration » (GET /permissions-admin/screens).

import { createPermissionStore } from './permission-store.js'

export type EntiteConsole = 'etm' | 'trm' | 'expe'
export type SectionConsole =
  | 'agents' | 'automates' | 'taches' | 'charge' | 'rh_employes' | 'rh_entretiens' | 'outils' | 'inventaire'

interface EcranConsole { section: SectionConsole; label: string }

/** The sections each entity has, in the sidebar's order (the console's
 *  sections.ts). */
const SECTIONS: Record<EntiteConsole, readonly EcranConsole[]> = {
  etm: [
    { section: 'agents', label: 'Agents IA' },
    { section: 'automates', label: 'Automates' },
    { section: 'taches', label: 'Tâches planifiées' },
    { section: 'charge', label: 'Charge opérationnelle' },
    { section: 'rh_employes', label: 'RH › Employés' },
    { section: 'rh_entretiens', label: 'RH › Entretiens' },
    { section: 'outils', label: 'Outils' },
    { section: 'inventaire', label: 'Inventaire' },
  ],
  trm: [
    { section: 'agents', label: 'Agents IA' },
    { section: 'automates', label: 'Automates' },
    { section: 'taches', label: 'Tâches planifiées' },
    { section: 'charge', label: 'Charge opérationnelle' },
    { section: 'rh_employes', label: 'RH › Employés' },
    { section: 'rh_entretiens', label: 'RH › Entretiens' },
    { section: 'outils', label: 'Outils' },
  ],
  expe: [
    { section: 'agents', label: 'Agents IA' },
    { section: 'automates', label: 'Automates' },
    { section: 'taches', label: 'Tâches planifiées' },
  ],
}

const NOMS: Record<EntiteConsole, string> = { etm: 'ETS Malterre', trm: 'Tricotage Malterre', expe: 'Expéditions' }
export const ENTITES_CONSOLE = Object.keys(SECTIONS) as EntiteConsole[]

const menuHref = (e: EntiteConsole) => `/console/${e}`
const ecranHref = (e: EntiteConsole, s: SectionConsole) => `/console/${e}/${s}`
const slug = (href: string) => href.replace(/^\//, '').replace(/[/-]/g, '_')

/** Grant key of an entity. */
export const cleEntite = (e: EntiteConsole) => `screen_${slug(menuHref(e))}`
/** Hide key of a section inside a granted entity. */
export const cleMasque = (e: EntiteConsole, s: SectionConsole) => `hide_${slug(ecranHref(e, s))}`

/** The manifest the Écrans tab draws (same shape as GET /permissions/screens). */
export const CONSOLE_SCREEN_MENUS = ENTITES_CONSOLE.map((e) => ({
  id: `console-${e}`,
  href: menuHref(e),
  label: NOMS[e],
  screens: SECTIONS[e].map((x) => ({ href: ecranHref(e, x.section), label: x.label })),
}))

const CLES: ReadonlySet<string> = new Set(ENTITES_CONSOLE.flatMap((e) => [cleEntite(e), ...SECTIONS[e].map((x) => cleMasque(e, x.section))]))

export const isConsoleKey = (k: string) => CLES.has(k)

/** Every entity grant: what the effective admin is reported as holding. */
export const toutesLesEntites = () => ENTITES_CONSOLE.map(cleEntite)

const store = createPermissionStore('admin', isConsoleKey)

export const getConsolePermissions = (userId: number) => store.get(userId)
export const setConsolePermissions = (userId: number, keys: readonly string[]) => store.set(userId, keys)
export const getAllConsolePermissions = () => store.all()

/** Whether these keys open a section of an entity: the entity granted, the
 *  section existing for it and not hidden. */
export function ouvre(granted: ReadonlySet<string>, e: EntiteConsole, s: SectionConsole): boolean {
  return SECTIONS[e].some((x) => x.section === s) && granted.has(cleEntite(e)) && !granted.has(cleMasque(e, s))
}

/** What a user may open: read on every request, never cached beyond the
 *  store's own 30 s (a withdrawal takes effect within that). */
export async function droitsConsole(userId: number | undefined, admin: boolean): Promise<(e: EntiteConsole, s: SectionConsole) => boolean> {
  if (admin) return (e, s) => SECTIONS[e].some((x) => x.section === s)
  if (!userId) return () => false
  const granted = new Set(await getConsolePermissions(userId))
  return (e, s) => ouvre(granted, e, s)
}
