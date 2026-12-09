// Expe screen access: which menus and screens an Expe user can open.
//
// Mirror of lib/screen-keys.ts and lib/screen-keys-trm.ts over Expe's
// navigation (repo expe, apps/web/src/ecrans.ts), a SEPARATE module for the
// same reason: its own menus, its own store (lib/permissions-expe.ts). The key
// shapes are the two ERPs':
//
//   • MENU level is a GRANT, default closed: `screen_<menu>`
//   • SCREEN level is a HIDE, inside a granted menu: `hide_<menu>_<screen>`
//
// Read as one sentence: « you grant menus; inside a menu you can remove
// screens ». Enforced on the nav and the router only, never a security
// boundary: confidential data gets its own action key in
// permission-keys-expe.ts, checked server side.
//
// Expe's home is not listed: every member opens it (being a member is the
// right to enter, lib/expe-acces.ts). Each screen of Expe gets its row here
// when it is built, mirrored by hand from Expe's ecrans.ts: the Console
// Administration reads this manifest (GET /permissions-expe/screens) to draw
// the Écrans tab, since it cannot import Expe's navigation. A menu without
// tabs is its one screen (`screens` empty); a menu with tabs lists them.

export interface ExpeScreenDef {
  /** Route of the screen, e.g. '/transporteurs/fiche'. */
  href: string
  label: string
}

export interface ExpeMenuDef {
  /** Nav id, e.g. 'en-route'. */
  id: string
  /** Route of the menu itself, e.g. '/en-route'. */
  href: string
  label: string
  screens: readonly ExpeScreenDef[]
  /** false = granted person by person, never to everybody at once. */
  seed?: false
}

export const EXPE_SCREEN_MENUS: readonly ExpeMenuDef[] = [
  // What ETM made and no transport carries yet (Vincent 2026-11-30): the avis
  // going to a client, the bons de transfert between us and a sous-traitant.
  {
    id: 'a-faire-partir', href: '/a-faire-partir', label: 'À faire partir',
    screens: [
      { href: '/a-faire-partir/expeditions', label: 'Expéditions' },
      { href: '/a-faire-partir/transferts', label: 'Transferts' },
    ],
  },
  { id: 'transports', href: '/transports', label: 'Transports', screens: [] },
  // The carriers: their coordinates and contacts, their price grids, their
  // invoices (Vincent 2026-12-08: a menu of its own, « Paramètres » is gone).
  { id: 'transporteurs', href: '/transporteurs', label: 'Transporteurs', screens: [] },
  // The places goods leave from, with Expe's settings for their transports
  // (Vincent 2026-12-09: MATEL orders its own pickups).
  { id: 'sous-traitants', href: '/sous-traitants', label: 'Sous-traitants', screens: [] },
]

/** '/a-faire-partir' → 'a_faire_partir' */
function slug(href: string): string {
  return href.replace(/^\//, '').replace(/[/-]/g, '_')
}

/** Grant key for a whole menu. Default closed: no key, no menu. */
export function expeMenuAccessKey(menuHref: string): string {
  return `screen_${slug(menuHref)}`
}

/** Hide key for one screen inside a granted menu. Absent = visible. */
export function expeScreenHideKey(screenHref: string): string {
  return `hide_${slug(screenHref)}`
}

/** Every menu grant key: what an effective admin is reported as holding. */
export function allExpeMenuAccessKeys(): string[] {
  return EXPE_SCREEN_MENUS.map((m) => expeMenuAccessKey(m.href))
}

const VALID_EXPE_SCREEN_KEYS: ReadonlySet<string> = new Set([
  ...EXPE_SCREEN_MENUS.map((m) => expeMenuAccessKey(m.href)),
  ...EXPE_SCREEN_MENUS.flatMap((m) => m.screens.map((s) => expeScreenHideKey(s.href))),
])

/** True for a key belonging to this axis (menu grant or screen hide). */
export function isExpeScreenAccessKey(k: string): boolean {
  return VALID_EXPE_SCREEN_KEYS.has(k)
}
