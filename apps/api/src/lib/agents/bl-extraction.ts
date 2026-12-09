// Agent « BL Ennoblisseur » — the pure half: prompt, JSON schema, normalisation of
// what the model returns, and the checks that decide whether a BL may be
// written without a human. No I/O here (tests: bl-extraction.test.ts).
//
// Benchmark 2026-09-22 (120 MATEL BLs from ged, reference checked by hand):
// OCR + mistral-small read 119/120 exactly and never produced a wrong BL that
// these checks let through. The miss was a fax scan where OCR read the
// commande « 8869 » as « SS69 » — caught by the format check below.
//
// Two MATEL layouts exist and both must pass:
//   - current: « BORDEREAU DE LIVRAISON N° 109152 A », « Ligne 1 », one piece
//     per row, totals « Nombre Pièces / Poids Total / Métrage Total »;
//   - older: « N° 108914 » (no letter), merged rolls « 3510/11+3510/2 » or the
//     shorthand « 3067/17+3 » (= 3067/17 + 3067/3), totals « Nbre roules /
//     Poids total en Kg / Métrage total ».

import { messageMetragesSuspects, metragesSuspects } from './bl-diagnostics.js'
import { analyserDefauts, bonificationDesDefauts, defautsDuModele, lireDefauts, type DefautsBl } from '../bonification.js'
export const BL_PROMPT_V1 = `Tu extrais les données d'un bordereau de livraison (BL) du teinturier MATEL COULEURS TEXTILES adressé à Malterre.

Champs :
- numero_commande : le "Commande n°", 4 chiffres.
- numero_bordereau : le numéro après "BORDEREAU DE LIVRAISON N°" : 6 chiffres, parfois suivis d'une lettre. Sans espace (ex. "109152A", ou "108914" s'il n'y a pas de lettre).
- ligne : le numéro après "Ligne" dans l'en-tête (entier), null s'il est absent.
- pieces : une entrée par ligne du tableau des pièces (ou des rouleaux), dans l'ordre.
  - numero_piece : colonne "Numéro de pièce" (ou "Numéro de pièces", ou "Numéro de roule" quand elle contient des numéros comme 3476/80). Recopie-le exactement tel qu'imprimé, y compris les pièces assemblées avec "+" (ex. "3510/11+3510/2", "3067/17+3"). Ne mets jamais le numéro de rouleau "R1", "R2"…
  - poids : colonne "Poids" en kg, nombre décimal (virgule française convertie en point).
  - metrage : colonne "Métrage" en mètres, nombre décimal.
  - observations : colonne "Observations" (ou "Observations+N° de pièces"), texte tel quel, "" si vide. N'y mets JAMAIS le contenu de la colonne "Variante / Coloris" ni le numéro de bordereau du tricoteur.
- nombre_pieces : "Nombre Pièces" ou "Nbre roules" ; poids_total : "Poids Total" ou "Poids total en Kg" ; metrage_total : "Métrage Total". null s'ils sont absents.

Ne calcule rien, ne devine rien : recopie ce qui est imprimé. Réponds uniquement avec le JSON.`

// ── v6: the defects of each roll (LIVA #1449, Vincent 2026-12-09) ──────────
//
// ETM compensates each defect of a finished roll in length (bonification,
// lib/bonification.ts). Tricobot counts the defects the dyer wrote; the code
// applies the charter, never the model. Who reads what:
//   - the code, every observation it understands whole (« 2 trous,
//     1aiguille/2m, 4 taches », TAD's « 2J 4V 5R »): 97 % of them in
//     the backtest, where the model added wrong now and then;
//   - the model, the rest: plain words (« Traces noires début de pièce »),
//     a part that opens on a word (« tirelles 1 tache »), « Marbrures » it
//     leaves to a person (defauts_a_compter);
//   - where the code reads part of what the model read, both must agree, or
//     the réception is warned (`defautsRelus`).
//
// Two calls, never one: asked in the same call as the BL, the defects moved
// what v5 read right (the backtest of 2026-12-09: a métrage 28,6 read 25,5, a
// weight read 0, « Tirelles » dropped from an observation, the same on every
// try). So the reading stays v5's, word for word, and a second, small call
// counts the defects of the observations it read (`lireDefautsDesPieces` in
// bl-ennoblisseur.ts). A dyer's prompt carries both, its reading and, after
// SEPARATEUR_DEFAUTS, how to count that dyer's defects: one prompt per dyer
// in the Prompt tab, as before. A version without that part counts nothing.

/** Splits a dyer's prompt: the BL's reading, then (from v6) the defects' counting. */
export const SEPARATEUR_DEFAUTS = '\n\n=== DÉFAUTS ===\n'

/** A dyer's prompt as its two calls read it. Pure. */
export function partiesDuPrompt(prompt: string): { lecture: string; defauts: string | null } {
  const i = prompt.indexOf(SEPARATEUR_DEFAUTS)
  return i < 0 ? { lecture: prompt, defauts: null } : { lecture: prompt.slice(0, i), defauts: prompt.slice(i + SEPARATEUR_DEFAUTS.length).trim() }
}

/** Whether a prompt counts the defects (v6 onwards). */
export const lisDefauts = (prompt: string) => partiesDuPrompt(prompt).defauts != null

/** The defects' counting, for every dyer; `conventions` says how this one writes them. */
export const consigneDefauts = (ennoblisseur: string, conventions: string) => `Tu comptes les défauts que l'ennoblisseur ${ennoblisseur} a écrits dans l'observation de chaque pièce d'un bon de livraison, pour Malterre. Tu reçois les pièces, chacune avec son observation telle qu'imprimée. Rends une entrée par pièce, dans le même ordre, avec le même numero_piece :
- defauts_ponctuels : le nombre de défauts ponctuels ou localisés que l'observation compte : taches, trous, salissures, coutures, coupes, cassures, défauts de tricotage, aiguilles sans longueur écrite… Le nombre écrit devant un défaut est son nombre, ni plus ni moins : "4 taches" = 4, "1 trou, 2 défauts" = 3, "2 coupes, 1 tache" = 3. Un défaut au singulier sans nombre compte 1 ("trou, 2 taches" = 3). 0 s'il n'y en a pas.
- defauts_longs : un élément { nombre, longueur_m } par défaut dont l'observation écrit la longueur, en mètres : "aiguille/5m" = { nombre: 1, longueur_m: 5 } ; "2 passages TH/6m" = { nombre: 2, longueur_m: 6 } ; "barre/30cm" = { nombre: 1, longueur_m: 0.3 } ; "3*2m mal uni" (3 fois 2 m) = { nombre: 3, longueur_m: 2 } ; "cassure/10 premiers m" = { nombre: 1, longueur_m: 10 }. Un défaut long n'est pas compté une seconde fois dans defauts_ponctuels. Une position dans la pièce ("à 19 mètres", "début de pièce") n'est pas une longueur. longueur_m n'est jamais 0 : un défaut sans longueur écrite est ponctuel. [] s'il n'y en a pas.
- defauts_a_compter : true seulement si l'observation signale des défauts sans aucun nombre qui dise combien ("Nombreux défauts", "Taches", "Marbrures" sur toute la pièce) : ne compte pas ceux-là, une personne le fera. Un nombre écrit se compte toujours : "5 défauts" = 5 ponctuels, pas à compter. false sinon.
Ne sont pas des défauts : "Tirelles", "avec pièce 3496/3", "2e choix" (c'est le choix), un nombre seul sans mot ("74,9").
${conventions}
Tu comptes les défauts écrits, tu ne calcules jamais de longueur à déduire. Réponds uniquement avec le JSON.`

/** v6 for MATEL: v5's reading, word for word, and its defects. */
export const BL_PROMPT_V6 = `${BL_PROMPT_V1}${SEPARATEUR_DEFAUTS}${consigneDefauts('MATEL COULEURS TEXTILES',
  `MATEL écrit "nombre + défaut" séparés par des virgules, la longueur d'un défaut long après une barre : "1FC, aiguille/5m, 6 taches" = 7 ponctuels (FC = fausse couture) et { nombre: 1, longueur_m: 5 }. "TB" (trace blanche) est un défaut : "2 TB" = 2. MATEL abrège parfois : "2df" = 2 défauts, "3ta" = 3 taches.`)}`

/** What the defects' call returns. */
export const DEFAUTS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    pieces: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          numero_piece: { type: 'string' },
          defauts_ponctuels: { type: 'integer' },
          defauts_longs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { nombre: { type: 'integer' }, longueur_m: { type: 'number' } },
              required: ['nombre', 'longueur_m'],
            },
          },
          defauts_a_compter: { type: 'boolean' },
        },
        required: ['numero_piece', 'defauts_ponctuels', 'defauts_longs', 'defauts_a_compter'],
      },
    },
  },
  required: ['pieces'],
} as const

/** What the defects' call is given: the pieces whose observation the code
 *  cannot read whole (plain words, a form it does not know). */
export const piecesACompter = (e: BlExtraction) =>
  e.pieces.filter((p) => p.observations.trim() && !analyserDefauts(p.observations).complet).map((p) => ({ numero_piece: p.numero_piece, observation: p.observations }))

/** The extraction with each piece's defects. Where the code reads the whole
 *  observation (« 2 trous, 1aiguille/2m », « 2J 4V 5R »), its reading: the
 *  model, asked for a sum, added wrong now and then (backtest 2026-12-09:
 *  « 3V 2R » = 9), and the rule reads those forms without fail. Elsewhere,
 *  what the model counted, matched on the piece's number (a number printed
 *  twice: in order). A piece the model left out has none (null): the
 *  réception reads its observation. Pure. */
export function avecDefautsLus(e: BlExtraction, raw: unknown): BlExtraction {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const lus = (Array.isArray(o.pieces) ? o.pieces : []).map((x) => (x && typeof x === 'object' ? x : {}) as Record<string, unknown>)
  const restants = [...lus]
  return {
    ...e,
    pieces: e.pieces.map((p) => {
      const { defauts_a_compter: _a, ...sans } = p
      if (!p.observations.trim()) return { ...sans, defauts: { ponctuels: 0, longs: [] } }
      const code = analyserDefauts(p.observations)
      if (code.complet) return { ...sans, defauts: code.defauts }
      const i = restants.findIndex((x) => String(x.numero_piece ?? '').replace(/\s/g, '') === p.numero_piece.replace(/\s/g, ''))
      if (i < 0) return { ...sans, defauts: null }
      const [x] = restants.splice(i, 1)
      return {
        ...sans,
        defauts: defautsDuModele(x.defauts_ponctuels ?? 0, x.defauts_longs ?? []),
        ...(x.defauts_a_compter === true ? { defauts_a_compter: true } : {}),
      }
    }),
  }
}

export const BL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    numero_commande: { type: 'string' },
    numero_bordereau: { type: 'string' },
    ligne: { type: ['integer', 'null'] },
    pieces: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          numero_piece: { type: 'string' },
          poids: { type: 'number' },
          metrage: { type: 'number' },
          observations: { type: 'string' },
        },
        required: ['numero_piece', 'poids', 'metrage', 'observations'],
      },
    },
    nombre_pieces: { type: ['integer', 'null'] },
    poids_total: { type: ['number', 'null'] },
    metrage_total: { type: ['number', 'null'] },
  },
  required: ['numero_commande', 'numero_bordereau', 'ligne', 'pieces', 'nombre_pieces', 'poids_total', 'metrage_total'],
} as const

export interface BlPiece {
  /** As written into data_bl_tricotbot.num_piece: components joined by « + »,
   *  shorthand expanded (« 3067/17+3 » → « 3067/17+3067/3 »). */
  numero_piece: string
  /** The individual écru numeros (one, or several for a merged roll). */
  composants: string[]
  poids: number | null
  metrage: number | null
  observations: string
  /** The roll's defects as Tricobot read them (LIVA #1449, from v6: the
   *  model's `defauts_ponctuels` / `defauts_longs`), null before. */
  defauts?: DefautsBl | null
  /** v6: the observation names defects without their number (« Nombreux
   *  défauts »): none counted, a person counts them at the réception. */
  defauts_a_compter?: boolean
}

export interface BlExtraction {
  numero_commande: string
  numero_bordereau: string
  ligne: number | null
  pieces: BlPiece[]
  nombre_pieces: number | null
  poids_total: number | null
  metrage_total: number | null
  /** TAD: « OF n° » — its lot (TA<OF>). '' elsewhere. */
  numero_of: string
  /** TAD: the company the goods were shipped to, '' when not printed. */
  destinataire: string
}

const toNum = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null
}
const toInt = (v: unknown): number | null => {
  const n = toNum(v)
  return n == null ? null : Math.trunc(n)
}

const PIECE_RE = /^\d+\/\d+(-\d+)?$/

/** Split a printed piece number into écru numeros. A bare number after a
 *  « + » is a shorthand for another piece of the previous OF:
 *  « 3067/17+3 » → ['3067/17', '3067/3'], « 3532/2+3 » → ['3532/2', '3532/3']. */
export function composantsDe(numero: string): string[] {
  const parts = numero.replace(/\s/g, '').split('+').filter(Boolean)
  const out: string[] = []
  let of: string | null = null
  for (const p of parts) {
    if (/^\d+$/.test(p) && of) {
      out.push(`${of}/${p}`)
    } else {
      out.push(p)
      const m = /^(\d+)\//.exec(p)
      if (m) of = m[1]
    }
  }
  return out
}

/** Normalise the model's JSON into a BlExtraction. Never throws on a
 *  missing field — the checks report what is wrong. */
export function normaliserExtraction(raw: unknown): BlExtraction {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const pieces = Array.isArray(o.pieces) ? o.pieces : []
  return {
    numero_commande: String(o.numero_commande ?? '').replace(/\s/g, ''),
    numero_bordereau: String(o.numero_bordereau ?? '').replace(/\s/g, '').toUpperCase(),
    ligne: toInt(o.ligne),
    pieces: pieces.map((p) => {
      const r = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>
      // TAD prints the choice after a bar: « 3379/80|A ».
      const composants = composantsDe(String(r.numero_piece ?? '').split('|')[0])
      return {
        numero_piece: composants.join('+'),
        composants,
        poids: toNum(r.poids),
        metrage: toNum(r.metrage),
        observations: String(r.observations ?? '').trim(),
      }
    }),
    nombre_pieces: toInt(o.nombre_pieces),
    poids_total: toNum(o.poids_total),
    metrage_total: toNum(o.metrage_total),
    numero_of: String(o.numero_of ?? '').replace(/\s/g, ''),
    destinataire: String(o.destinataire ?? '').trim(),
  }
}

/** « 109152A » → « MA109152 », « 108914 » → « MA108914 » — the lot the n8n
 *  workflow wrote (the réception dialog pre-fills it on every roll). */
export function lotDuBordereau(numeroBordereau: string): string {
  const m = /^(\d{6})/.exec(numeroBordereau)
  return m ? `MA${m[1]}` : ''
}

/** Indexes of the attachments that belong to the same BL, in order. A BL
 *  scanned as several PDFs (ged 10620 + 10621) carries one bordereau number
 *  on each page; an unreadable number stays on its own. */
export function grouperPages(pages: readonly BlExtraction[], cle: (p: BlExtraction, i: number) => string = (p) => p.numero_bordereau): number[][] {
  const groupes: number[][] = []
  const parNumero = new Map<string, number[]>()
  pages.forEach((p, i) => {
    const k = cle(p, i)
    if (!k) { groupes.push([i]); return }
    const g = parNumero.get(k)
    if (g) g.push(i)
    else { const n = [i]; parNumero.set(k, n); groupes.push(n) }
  })
  return groupes
}

/** One extraction per BL: pieces concatenated, header from the first page
 *  that has it, printed totals from the page that carries them. */
export function fusionnerPages(pages: readonly BlExtraction[], cle?: (p: BlExtraction, i: number) => string): BlExtraction[] {
  return grouperPages(pages, cle).map((idx) => {
    const ps = idx.map((i) => pages[i])
    if (ps.length === 1) return ps[0]
    const premier = <T,>(f: (p: BlExtraction) => T | null | '') => ps.map(f).find((v) => v != null && v !== '') ?? null
    const dernier = <T,>(f: (p: BlExtraction) => T | null) => [...ps].reverse().map(f).find((v) => v != null) ?? null
    return {
      numero_commande: (premier((p) => p.numero_commande) as string | null) ?? '',
      numero_bordereau: ps[0].numero_bordereau,
      ligne: premier((p) => p.ligne) as number | null,
      pieces: ps.flatMap((p) => p.pieces),
      nombre_pieces: dernier((p) => p.nombre_pieces),
      poids_total: dernier((p) => p.poids_total),
      metrage_total: dernier((p) => p.metrage_total),
      numero_of: (premier((p) => p.numero_of) as string | null) ?? '',
      destinataire: (premier((p) => p.destinataire) as string | null) ?? '',
    }
  })
}

export type Gravite = 'bloquant' | 'avertissement'

export interface Controle {
  code: string
  gravite: Gravite
  message: string
}

/** What differs per dyer in the checks (bl-profils.ts reglesDe()). */
export interface ReglesControle {
  bordereauRe: RegExp
  /** TAD: the OF number is the lot, it must be readable. */
  ofRequis: boolean
  /** The weight is written into the réception (MATEL). When it is not, a
   *  missing or inconsistent weight only warns: the métrage is what matters. */
  poidsUtile: boolean
  /** TAD's BL (v6): a roll it combined from several pieces prints 0 m on every
   *  piece but the last, which carries the roll's whole length (`roulesCombinees`). */
  roulesCombinees?: boolean
}

export const REGLES_MATEL: ReglesControle = { bordereauRe: /^\d{6}[A-Z]?$/, ofRequis: false, poidsUtile: true }

/** TAD's way of printing a roll combined from several pieces on its BL
 *  (Vincent 2026-12-07, from TAD on the phone): its « stock fini à
 *  disposition » details each piece with its « n° roule », its BL prints 0 m
 *  on every piece of the roll but the last, which carries the roll's whole
 *  length; each weight stays its piece's (BL 346472: 3578/43 0 m 5,1 kg then
 *  3578/44 41 m 9 kg, after 13 m + 28 m at the mise à dispo). A group is a run
 *  of weighed pieces at 0 m closed by a weighed piece with a length. Indexes
 *  into `pieces`, in order. Pure. */
export function roulesCombinees(pieces: ReadonlyArray<Pick<BlPiece, 'poids' | 'metrage'>>): number[][] {
  const out: number[][] = []
  let courant: number[] = []
  pieces.forEach((p, i) => {
    const pese = (p.poids ?? 0) > 0
    if (pese && p.metrage === 0) { courant.push(i); return }
    if (pese && (p.metrage ?? 0) > 0 && courant.length) out.push([...courant, i])
    courant = []
  })
  return out
}

/** Checks on the extraction alone (no database). A « bloquant » check sends
 *  the BL to a human; an « avertissement » is shown but does not block. */
export function controlerExtraction(e: BlExtraction, regles: ReglesControle = REGLES_MATEL): Controle[] {
  const out: Controle[] = []
  const bloque = (code: string, message: string) => out.push({ code, gravite: 'bloquant', message })
  const avertit = (code: string, message: string) => out.push({ code, gravite: 'avertissement', message })

  // « 9040+9045 »: one lot dyed for several orders (BL 109402A) — readable;
  // resoudreBl() says which piece goes where and keeps it for a person.
  if (!/^\d{4}(\+\d{4})*$/.test(e.numero_commande)) bloque('commande_format', `Numéro de commande illisible (« ${e.numero_commande || '—'} »).`)
  if (!regles.bordereauRe.test(e.numero_bordereau)) bloque('bordereau_format', `Numéro de bordereau illisible (« ${e.numero_bordereau || '—'} »).`)
  if (regles.ofRequis && !/^\d{6}$/.test(e.numero_of)) bloque('of_format', `Numéro d’OF illisible (« ${e.numero_of || '—'} »).`)
  const pesee = (code: string, message: string) => (regles.poidsUtile ? bloque : avertit)(code, message)
  if (e.pieces.length === 0) bloque('aucune_piece', 'Aucune pièce lue sur le BL.')

  // A piece the dyer cut in two is printed twice under the same number, one
  // part unweighed: « 3351/18 | 0,00 | 40,00 | Client » then « 3351/18 | 21,10 |
  // 65,00 ». Legitimate (the réception splits it into -1 / -2), so it only warns.
  const lignesPar = new Map<string, BlPiece[]>()
  for (const p of e.pieces) lignesPar.set(p.numero_piece, [...(lignesPar.get(p.numero_piece) ?? []), p])
  const coupees = new Set(
    [...lignesPar].filter(([, ls]) => ls.length === 2 && ls.some((l) => l.poids === 0) && ls.some((l) => (l.poids ?? 0) > 0)).map(([n]) => n),
  )
  for (const n of coupees) {
    avertit('piece_coupee', `La pièce ${n} a été coupée en deux par le teinturier (une partie non pesée) : à scinder à la réception.`)
  }

  const vus = new Set<string>()
  for (const p of e.pieces) {
    if (p.composants.length === 0 || !p.composants.every((c) => PIECE_RE.test(c))) {
      bloque('piece_format', `Numéro de pièce illisible (« ${p.numero_piece || '—'} »).`)
    }
    const coupee = coupees.has(p.numero_piece)
    if (p.poids == null || p.poids < 0 || (p.poids === 0 && !coupee)) pesee('piece_poids', `Poids manquant pour la pièce ${p.numero_piece}.`)
    if (p.metrage == null || p.metrage < 0) bloque('piece_metrage', `Métrage manquant pour la pièce ${p.numero_piece}.`)
    if (coupee && vus.has(p.composants[0])) continue
    for (const c of p.composants) {
      if (vus.has(c)) bloque('piece_double', `La pièce ${c} apparaît deux fois sur le BL.`)
      vus.add(c)
    }
  }

  // The printed totals are the model-independent check. The BL itself is
  // sometimes inconsistent (« Nbre roules 10 » above 11 rows) and a BL scanned
  // as two attachments carries its totals on the last page only, so a missing
  // or mismatched total is a warning when the rest is clean — but a sum that
  // disagrees is a strong signal, so it blocks.
  const somme = (k: 'poids' | 'metrage') => Math.round(e.pieces.reduce((s, p) => s + (p[k] ?? 0), 0) * 100) / 100
  if (e.poids_total != null && Math.abs(somme('poids') - e.poids_total) > 0.051) {
    pesee('total_poids', `La somme des poids (${somme('poids')} kg) ne correspond pas au total imprimé (${e.poids_total} kg).`)
  }
  // TAD's total counts the 1st choice only (ged 4645: 594,2 m printed + 81,8 m
  // of 2nd choice = 676 m read); its prompt marks those pieces « 2e choix ».
  const premierChoix = Math.round(e.pieces.filter((p) => !/^2e choix/i.test(p.observations)).reduce((s, p) => s + (p.metrage ?? 0), 0) * 100) / 100
  if (e.metrage_total != null && Math.abs(somme('metrage') - e.metrage_total) > 0.051 && Math.abs(premierChoix - e.metrage_total) > 0.051) {
    bloque('total_metrage', `La somme des métrages (${somme('metrage')} m) ne correspond pas au total imprimé (${e.metrage_total} m).`)
  }
  // A métrage out of proportion with its weight (v4, BL 109368A: 19,8 m for
  // 21,6 kg beside ~108 m): the dyer's typo, which the totals repeat.
  // A TAD combined roll is one roll for that check: its weights summed, its length.
  const roules = regles.roulesCombinees ? roulesCombinees(e.pieces) : []
  const dansRoule = new Set(roules.flat())
  const suspects = metragesSuspects([
    ...e.pieces.filter((_, i) => !dansRoule.has(i)),
    ...roules.map((g) => {
      const der = e.pieces[g[g.length - 1]]
      return { ...der, poids: Math.round(g.reduce((s, i) => s + (e.pieces[i].poids ?? 0), 0) * 1000) / 1000 }
    }),
  ])
  if (suspects.length) bloque('metrage_suspect', messageMetragesSuspects(suspects))
  if (e.nombre_pieces != null && e.nombre_pieces !== e.pieces.length) {
    avertit('total_nombre', `Le BL annonce ${e.nombre_pieces} pièce(s), ${e.pieces.length} ligne(s) lue(s).`)
  }
  // No check on the destinataire: every dyer ships straight to the client
  // (Vincent, 2026-10-12 — MATEL just does not print it); the avis
  // d'expédition is made in ETM after the réception. The v2 warning
  // « livré directement… faire un transfert » was wrong in principle.
  // v6: defects written without their number are left to a person, who
  // counts them at the réception (the bonification would otherwise be 0).
  const aCompter = e.pieces.filter((p) => p.defauts_a_compter)
  if (aCompter.length) {
    avertit('defauts_a_compter', `Défauts signalés sans leur nombre : ${aCompter.map((p) => `${p.numero_piece} (« ${p.observations || '?'} »)`).join(', ')}. Comptez-les à la réception : la bonification en dépend.`)
  }
  // « Le modèle lit, le code vérifie » (v6): where the code can read the
  // observation too (it carries a figure: « 3 taches, aiguille/5m », TAD's
  // codes), both readings must agree, or a person settles it. Plain words
  // (« Traces noires début de pièce ») are the model's alone.
  const relus = defautsRelus(e.pieces)
  if (relus.length) {
    avertit('defauts_relus', `Défauts lus de deux façons : ${relus.map((r) => `${r.numero} « ${r.observation} » : Tricobot ${r.tricobot}, relecture ${r.relecture}`).join(' ; ')}. Vérifiez-les à la réception : la bonification en dépend.`)
  }
  if (e.poids_total == null && e.metrage_total == null) {
    avertit('totaux_absents', 'Aucun total imprimé sur ce document (BL sur plusieurs pages ?) : les pièces n’ont pas pu être recoupées.')
  }
  return out
}

export const estBloquant = (cs: readonly Controle[]) => cs.some((c) => c.gravite === 'bloquant')

/** The pieces whose defects the model and the code's own reading of the
 *  observation (lib/bonification.ts lireDefauts) count differently, where the
 *  code can read it (a figure in it). A piece left to a person (« à compter »)
 *  or without defects read is not compared. Pure. */
export function defautsRelus(pieces: readonly BlPiece[]): Array<{ numero: string; observation: string; tricobot: string; relecture: string }> {
  const dire = (d: { nbDefauts: number; bonificationMl: number }) => `${d.nbDefauts} (${String(d.bonificationMl).replace('.', ',')} m)`
  const out: Array<{ numero: string; observation: string; tricobot: string; relecture: string }> = []
  for (const p of pieces) {
    if (!p.defauts || p.defauts_a_compter || !/\d/.test(p.observations)) continue
    const m = bonificationDesDefauts(p.defauts)
    const c = lireDefauts(p.observations)
    if (m.nbDefauts === c.nbDefauts && Math.abs(m.bonificationMl - c.bonificationMl) < 0.005) continue
    out.push({ numero: p.numero_piece, observation: p.observations, tricobot: dire(m), relecture: dire(c) })
  }
  return out
}
