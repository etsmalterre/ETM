// Tricobot reads ETM through the MPS API itself, as the person who asks
// (feature ia-general, Vincent 2026-12-22: « que Tricobot ait tout simplement
// accès à l'API qui est derrière la base de données »).
//
// - Same answers as the screens: computed statuses, délais, amounts come from
//   the routes the screens call, never from raw tables.
// - Same rights as the person: ⚠️ most GET routes check no right themselves
//   (the screens hide the menus), so each catalogue entry names the screen or
//   key the person must hold, checked HERE before the call (`peutLire`); the
//   call then carries the person's own session cookie, so a route that does
//   check (finance, factures SST) decides too. Isa sees what Isa sees.
// - Read-only by construction: only GET, and only the addresses of the
//   catalogue (catalogue.ts), each checked for side effects before it was
//   listed. Nothing else is reachable.
// - Bounded: a long list is cut before the model reads it (cost), and so is
//   any long string (photos, files).

import type { Request } from 'express'
import { SESSION_COOKIE_NAME, isEffectiveAdmin } from '../auth.js'
import { userCanOpenScreen, userHasPermission } from '../permissions.js'
import { CATALOGUE, type Lecture } from './catalogue.js'

/** Rows of one list the model reads; the rest is counted, not sent. */
export const LIGNES_MAX = 60
/** Characters of one reading the model receives. */
export const CARACTERES_MAX = 40_000
const CHAINE_MAX = 1_500
const DELAI_MS = 30_000

/** An id segment: digits only (a `:kind` takes its listed values). */
const SEGMENT = '[0-9]{1,12}'

function motif(l: Lecture): RegExp {
  const corps = l.chemin
    .split('/')
    .map((p) => {
      if (!p.startsWith(':')) return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const valeurs = l.valeurs?.[p.slice(1)]
      return valeurs ? `(?:${valeurs.join('|')})` : SEGMENT
    })
    .join('/')
  return new RegExp(`^${corps}$`)
}

// Fewer `:segments` first: a literal path wins over a pattern.
const MOTIFS = CATALOGUE.map((l) => ({ lecture: l, re: motif(l), n: (l.chemin.match(/:/g) ?? []).length })).sort((a, b) => a.n - b.n)

export type Refus = { refus: string }

/** The catalogue entry an address belongs to, or why it is refused. */
export function lectureAutorisee(adresse: string): { lecture: Lecture; chemin: string; requete: string } | Refus {
  const a = adresse.trim().replace(/^\/api(?=\/)/, '')
  if (!a.startsWith('/')) return { refus: 'L’adresse doit commencer par « / », par exemple /commandes-client/123.' }
  if (/\.\.|%|\\|#|\s/.test(a)) return { refus: 'Adresse refusée.' }
  const [chemin, requete = ''] = a.split('?', 2)
  const trouve = MOTIFS.find((m) => m.re.test(chemin))
  if (!trouve) return { refus: `« ${chemin} » n’est pas dans les lectures permises. Choisis une adresse de la liste.` }
  return { lecture: trouve.lecture, chemin, requete }
}

/** Cuts long lists and long strings, recursively; says what it cut. */
export function raccourcir(v: unknown, profondeur = 0): unknown {
  if (typeof v === 'string') return v.length > CHAINE_MAX ? `${v.slice(0, 200)}… [texte coupé, ${v.length} caractères]` : v
  if (Array.isArray(v)) {
    const garde = v.slice(0, LIGNES_MAX).map((x) => raccourcir(x, profondeur + 1))
    if (v.length > LIGNES_MAX) garde.push(`… ${v.length - LIGNES_MAX} autres éléments non montrés (${v.length} en tout) : affine la recherche.`)
    return garde
  }
  if (v && typeof v === 'object') {
    if (profondeur > 8) return '[trop profond]'
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) o[k] = raccourcir(x, profondeur + 1)
    return o
  }
  return v
}

/** Whether the person holds one of the entry's accesses. */
export async function peutLire(req: Request, l: Lecture): Promise<boolean> {
  if (req.userId === undefined) return false
  const admin = isEffectiveAdmin(req)
  for (const a of l.acces) {
    if ('admin' in a) {
      if (admin) return true
    } else if ('permission' in a) {
      if (await userHasPermission(req.userId, admin, a.permission)) return true
    } else if (await userCanOpenScreen(req.userId, admin, a.ecran[0], a.ecran[1])) return true
  }
  return false
}

/** Calls the API as the person and returns what the model will read. */
export async function lireEtm(req: Request, adresse: string): Promise<string> {
  const ok = lectureAutorisee(adresse)
  if ('refus' in ok) return ok.refus
  if (!(await peutLire(req, ok.lecture))) return 'Cette personne n’a pas accès à cet écran d’ETM : je ne peux pas le lire pour elle.'
  const jeton = (req as Request & { cookies?: Record<string, string> }).cookies?.[SESSION_COOKIE_NAME]
  if (!jeton) return 'Session introuvable : je ne peux pas lire ETM au nom de cette personne.'
  const port = process.env.PORT || 8080
  const url = `http://127.0.0.1:${port}/api${ok.chemin}${ok.requete ? `?${ok.requete}` : ''}`
  const r = await fetch(url, {
    method: 'GET',
    headers: { cookie: `${SESSION_COOKIE_NAME}=${jeton}`, accept: 'application/json' },
    signal: AbortSignal.timeout(DELAI_MS),
  })
  if (r.status === 401 || r.status === 403) return 'Cette personne n’a pas le droit de voir ça dans ETM.'
  if (r.status === 404) return 'Introuvable (ou pas visible pour cette personne).'
  if (r.status === 400) return `Demande refusée par ETM (paramètre manquant ou invalide) : ${(await r.text()).slice(0, 300)}`
  if (!r.ok) return `ETM a répondu une erreur (${r.status}).`
  if (!(r.headers.get('content-type') ?? '').includes('json')) return 'Cette adresse ne renvoie pas de données lisibles.'
  const texte = JSON.stringify(raccourcir(await r.json()))
  return texte.length > CARACTERES_MAX
    ? `${texte.slice(0, CARACTERES_MAX)}… [réponse coupée à ${CARACTERES_MAX} caractères sur ${texte.length} : affine la recherche]`
    : texte
}
