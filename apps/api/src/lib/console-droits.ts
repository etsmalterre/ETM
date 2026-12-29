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
//     (`hide_console_rh_trm_entretiens`);
//   • a PERMISSION is what one may do inside an open screen, a GRANT shown in
//     Utilisateurs › Permissions (Vincent 2026-12-10, Laetitia without the
//     Suivi nor the Entretiens of a fiche: « c'est plutôt des permissions de
//     RH », not screens). Today the tabs of an employee's fiche, per company:
//     `view_rh_trm_suivi` (Suivi, Arrêts de travail, Entretiens, Contrat,
//     Documents; Identité is the fiche itself). The Entretiens tab also needs
//     RH › Entretiens of the company, as before. Migration
//     0121_console_onglets_rh gave every RH member all of them.
//
//   • a menu of NO entity (Vincent 2026-12-29): Usine, the factory's closures,
//     one calendar for the building. Its grant `screen_console_usine` is the
//     whole right, reads and writes; it has no screen to hide (`ouvreMenu`).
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
  | 'agents' | 'automates' | 'taches' | 'charge' | 'rh_employes' | 'rh_entretiens' | 'compta_factures' | 'outils' | 'inventaire'
/** A tab of an employee's fiche (RH › Employés), Identité aside. */
export type OngletEmploye = 'suivi' | 'arrets' | 'entretiens' | 'contrat' | 'documents'

/** The fiche's tabs, in its order: the centre's row, then the right panel's. */
export const ONGLETS_EMPLOYE: readonly { cle: OngletEmploye; label: string }[] = [
  { cle: 'suivi', label: 'Suivi' },
  { cle: 'arrets', label: 'Arrêts de travail' },
  { cle: 'entretiens', label: 'Entretiens' },
  { cle: 'contrat', label: 'Contrat' },
  { cle: 'documents', label: 'Documents' },
]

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
  // Comptabilité (2026-12-22): screens per company, as RH; one so far.
  { id: 'compta', label: 'Comptabilité', ecrans: (['etm', 'trm'] as const).map((e) => ({ cle: `${e}_factures`, label: `${NOMS[e]} › Factures reçues` })) },
  { id: 'outils', label: 'Outils', ecrans: parEntite('etm', 'trm') },
  { id: 'inventaire', label: 'Inventaire', ecrans: parEntite('etm') },
  // The factory's closures: no entity, so no screen under the menu.
  { id: 'usine', label: 'Usine', ecrans: [] },
]

/** The console's menus that belong to no entity (the foot of its sidebar,
 *  Utilisateurs aside: the admin's alone, no key). */
export type MenuGlobalConsole = 'usine'

/** The menu and the screen a route's section of an entity is. */
function cible(e: EntiteConsole, s: SectionConsole): { menu: string; ecran: string } {
  if (s === 'rh_employes') return { menu: 'rh', ecran: `${e}_employes` }
  if (s === 'rh_entretiens') return { menu: 'rh', ecran: `${e}_entretiens` }
  if (s === 'compta_factures') return { menu: 'compta', ecran: `${e}_factures` }
  return { menu: s, ecran: e }
}

const menuHref = (menu: string) => `/console/${menu}`
const ecranHref = (menu: string, ecran: string) => `/console/${menu}/${ecran}`
const slug = (href: string) => href.replace(/^\//, '').replace(/[/-]/g, '_')

/** Grant key of a menu. */
export const cleMenu = (menu: string) => `screen_${slug(menuHref(menu))}`
/** Hide key of an entity inside a granted menu. */
export const cleMasque = (menu: string, ecran: string) => `hide_${slug(ecranHref(menu, ecran))}`
/** Permission key of a tab of an employee's fiche, in a company. */
export const cleOnglet = (e: EntiteConsole, onglet: OngletEmploye) => `view_rh_${e}_${onglet}`

/** The console's permission catalog (GET /permissions-admin/keys, same shape
 *  as an ERP's): one category per company's Employés, a key per tab. */
export const CONSOLE_PERMISSION_KEYS = (['etm', 'trm'] as const).flatMap((e) =>
  ONGLETS_EMPLOYE.map((o) => ({
    key: cleOnglet(e, o.cle),
    label: `Onglet « ${o.label} »`,
    description: o.cle === 'entretiens' ? 'Avec l’écran RH › Entretiens.' : '',
    category: `RH › ${NOMS[e]} › Employés`,
  })),
)

/** The manifest the Écrans tab draws (same shape as GET /permissions/screens). */
export const CONSOLE_SCREEN_MENUS = MENUS.map((m) => ({
  id: m.id,
  href: menuHref(m.id),
  label: m.label,
  screens: m.ecrans.map((x) => ({ href: ecranHref(m.id, x.cle), label: x.label })),
}))

const CLES: ReadonlySet<string> = new Set([
  ...MENUS.flatMap((m) => [cleMenu(m.id), ...m.ecrans.map((x) => cleMasque(m.id, x.cle))]),
  ...CONSOLE_PERMISSION_KEYS.map((k) => k.key),
])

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

/** Whether these keys open a tab of an employee's fiche: RH › Employés of the
 *  company open and the tab's permission held; the Entretiens tab also needs
 *  RH › Entretiens of the company (its behaviour before the tabs had keys). */
export function ouvreOnglet(granted: ReadonlySet<string>, e: EntiteConsole, onglet: OngletEmploye): boolean {
  if (!ouvre(granted, e, 'rh_employes')) return false
  if (!granted.has(cleOnglet(e, onglet))) return false
  return onglet !== 'entretiens' || ouvre(granted, e, 'rh_entretiens')
}

/** Whether these keys open a menu of no entity: its grant, nothing else. */
export const ouvreMenu = (granted: ReadonlySet<string>, menu: MenuGlobalConsole): boolean => granted.has(cleMenu(menu))

/** Whether a user may open a menu of no entity (exigerMenuConsole). */
export async function menuConsoleOuvert(userId: number | undefined, admin: boolean, menu: MenuGlobalConsole): Promise<boolean> {
  if (admin) return true
  if (!userId) return false
  return ouvreMenu(new Set(await getConsolePermissions(userId)), menu)
}

export interface DroitsConsole {
  ouvre: (e: EntiteConsole, s: SectionConsole) => boolean
  onglet: (e: EntiteConsole, o: OngletEmploye) => boolean
}

/** What a user may open, sections and tabs: read on every request, never
 *  cached beyond the store's own 30 s (a withdrawal takes effect within that). */
export async function droitsConsoleComplets(userId: number | undefined, admin: boolean): Promise<DroitsConsole> {
  if (admin) {
    const existeSection = (e: EntiteConsole, s: SectionConsole) => { const { menu, ecran } = cible(e, s); return existe(menu, ecran) }
    return { ouvre: existeSection, onglet: (e) => existeSection(e, 'rh_employes') }
  }
  if (!userId) return { ouvre: () => false, onglet: () => false }
  const granted = new Set(await getConsolePermissions(userId))
  return { ouvre: (e, s) => ouvre(granted, e, s), onglet: (e, o) => ouvreOnglet(granted, e, o) }
}

/** The sections alone (exigerConsole). */
export async function droitsConsole(userId: number | undefined, admin: boolean): Promise<(e: EntiteConsole, s: SectionConsole) => boolean> {
  return (await droitsConsoleComplets(userId, admin)).ouvre
}
