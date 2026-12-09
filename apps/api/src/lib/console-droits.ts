// What a member of the Console Administration may open in it (Vincent
// 2026-12-09). Until then, entering the console (membership 'admin',
// lib/console-acces.ts) opened every section, and RH alone had a lock, one
// grant for both companies in ETM's store. Laetitia needed RH › Employés of
// Tricotage Malterre alone, without Entretiens: the console now has its own
// store (table `permission`, app = 'admin') on the same two-axis model as the
// ERPs (lib/screen-keys.ts), over the console's own menus:
//
//   • a MENU is a section of the console's sidebar (Agents IA, Automates…), a
//     GRANT: `screen_console_rh`;
//   • a SCREEN is an entity it exists for (ETS Malterre, Tricotage Malterre,
//     Expéditions), a HIDE inside the granted menu: `hide_console_agents_expe`.
//     RH has four, each company's Employés and Entretiens
//     (`hide_console_rh_trm_entretiens`; the Entretiens tab of a fiche follows
//     Entretiens).
//
// Unlike an ERP's screen keys, these are a security boundary: every console
// route checks them (exigerConsole's `section`, lib/console-acces.ts; RH per
// company, routes/rh.ts). The effective admin passes everywhere. Utilisateurs
// is the admin's alone and has no key. The writes inside a section keep their
// company's action keys (edit_agents_ia…, in that company's store).
// Drawn by the Console Administration in Utilisateurs › Écrans, sub-tab
// « Console Administration » (GET /permissions-admin/screens), each menu with
// its icon in the console's sidebar (matched there by id).

import { createPermissionStore } from './permission-store.js'

export type EntiteConsole = 'etm' | 'trm' | 'expe'
/** What a console route serves: a section of an entity, RH split in two. */
export type SectionConsole =
  | 'agents' | 'automates' | 'taches' | 'charge' | 'rh_employes' | 'rh_entretiens' | 'outils' | 'inventaire'

const NOMS: Record<EntiteConsole, string> = { etm: 'ETS Malterre', trm: 'Tricotage Malterre', expe: 'Expéditions' }
export const ENTITES_CONSOLE: readonly EntiteConsole[] = ['etm', 'trm', 'expe']

interface MenuConsole { id: string; label: string; ecrans: readonly { cle: string; label: string }[] }

const parEntite = (...es: EntiteConsole[]) => es.map((e) => ({ cle: e, label: NOMS[e] }))

/** The console's menus, in its sidebar's order (the console's sections.ts,
 *  same ids), and the entities each exists for. */
const MENUS: readonly MenuConsole[] = [
  { id: 'agents', label: 'Agents IA', ecrans: parEntite('etm', 'trm', 'expe') },
  { id: 'automates', label: 'Automates', ecrans: parEntite('etm', 'trm', 'expe') },
  { id: 'taches', label: 'Tâches planifiées', ecrans: parEntite('etm', 'trm', 'expe') },
  { id: 'charge', label: 'Charge opérationnelle', ecrans: parEntite('etm', 'trm') },
  {
    id: 'rh',
    label: 'RH',
    ecrans: (['etm', 'trm'] as const).flatMap((e) => [
      { cle: `${e}_employes`, label: `${NOMS[e]} › Employés` },
      { cle: `${e}_entretiens`, label: `${NOMS[e]} › Entretiens` },
    ]),
  },
  { id: 'outils', label: 'Outils', ecrans: parEntite('etm', 'trm') },
  { id: 'inventaire', label: 'Inventaire', ecrans: parEntite('etm') },
]

/** The menu and the screen a route's section of an entity is. */
function cible(e: EntiteConsole, s: SectionConsole): { menu: string; ecran: string } {
  if (s === 'rh_employes') return { menu: 'rh', ecran: `${e}_employes` }
  if (s === 'rh_entretiens') return { menu: 'rh', ecran: `${e}_entretiens` }
  return { menu: s, ecran: e }
}

const menuHref = (menu: string) => `/console/${menu}`
const ecranHref = (menu: string, ecran: string) => `/console/${menu}/${ecran}`
const slug = (href: string) => href.replace(/^\//, '').replace(/[/-]/g, '_')

/** Grant key of a menu. */
export const cleMenu = (menu: string) => `screen_${slug(menuHref(menu))}`
/** Hide key of an entity inside a granted menu. */
export const cleMasque = (menu: string, ecran: string) => `hide_${slug(ecranHref(menu, ecran))}`

/** The manifest the Écrans tab draws (same shape as GET /permissions/screens). */
export const CONSOLE_SCREEN_MENUS = MENUS.map((m) => ({
  id: m.id,
  href: menuHref(m.id),
  label: m.label,
  screens: m.ecrans.map((x) => ({ href: ecranHref(m.id, x.cle), label: x.label })),
}))

const CLES: ReadonlySet<string> = new Set(MENUS.flatMap((m) => [cleMenu(m.id), ...m.ecrans.map((x) => cleMasque(m.id, x.cle))]))

export const isConsoleKey = (k: string) => CLES.has(k)

/** Every menu grant: what the effective admin is reported as holding. */
export const tousLesMenus = () => MENUS.map((m) => cleMenu(m.id))

const store = createPermissionStore('admin', isConsoleKey)

export const getConsolePermissions = (userId: number) => store.get(userId)
export const setConsolePermissions = (userId: number, keys: readonly string[]) => store.set(userId, keys)
export const getAllConsolePermissions = () => store.all()

const existe = (menu: string, ecran: string) => MENUS.some((m) => m.id === menu && m.ecrans.some((x) => x.cle === ecran))

/** Whether these keys open a section of an entity: its menu granted, the
 *  entity existing in it and not hidden. */
export function ouvre(granted: ReadonlySet<string>, e: EntiteConsole, s: SectionConsole): boolean {
  const { menu, ecran } = cible(e, s)
  return existe(menu, ecran) && granted.has(cleMenu(menu)) && !granted.has(cleMasque(menu, ecran))
}

/** What a user may open: read on every request, never cached beyond the
 *  store's own 30 s (a withdrawal takes effect within that). */
export async function droitsConsole(userId: number | undefined, admin: boolean): Promise<(e: EntiteConsole, s: SectionConsole) => boolean> {
  if (admin) return (e, s) => { const { menu, ecran } = cible(e, s); return existe(menu, ecran) }
  if (!userId) return () => false
  const granted = new Set(await getConsolePermissions(userId))
  return (e, s) => ouvre(granted, e, s)
}
