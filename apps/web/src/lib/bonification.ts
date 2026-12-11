// Mirror of apps/api/src/lib/bonification.ts `lireDefauts` (LIVA #1449): the
// reception form shows, as you type the dyer's observation, the defects and
// the bonification the API will record. The API stays the authority (it reads
// the observation again when nothing is typed). Change both, same tests.
// A count before a length is ONE zone (Vincent 2026-12-11): « 2 aig sur 1m50 »
// = 2 defects, 1,50 m; a count times a length is distinct pieces: « 3*2m » = 6 m.

/** The charter's allowance for one ponctual defect, in metres. */
export const BONIFICATION_PAR_DEFAUT_ML = 0.1

export interface DefautsLus {
  /** Number of defects (Simone Pérèle's « tare »). */
  nbDefauts: number
  /** Length compensated, metres. */
  bonificationMl: number
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** A length written after a defect: « /5m », « /2,5 m », « /30cm », « sur 3 m »,
 *  « /10 premiers m » (the roll's first or last metres: that length). */
const LONGUEUR = /(?:\/|\bsur\s+)\s*(\d+(?:[.,]\d+)?)\s*(?:(?:premiers?|derniers?)\s+)?(cm|m)\b/i

/** Several long defects of one length, the count first or last: « 3*2m mal
 *  uni », « cassure 2 x 3 m », « barrures/2m*2 ». */
const MULTIPLE = /(\d+)\s*[*x×]\s*(\d+(?:[.,]\d+)?)\s*(cm|m)\b/i
const MULTIPLE_APRES = /(\d+(?:[.,]\d+)?)\s*(cm|m)\s*[*x×]\s*(\d+)\b/i

/** A count written after the defect's word, MATEL's other form: « cassures*4 » = 4. */
const MOT_FOIS = /^[^\d*×]*[^\d\s*×]\s*(?:[*×]|\s+x)\s*(\d+)$/i

/** TAD's codes, its BL's legend: B tache, V trou, J tricotage / tissage,
 *  R aiguille / chaîne, FC couture. « 2J 4V 5R » = 11 ponctual defects. */
const CODES_TAD = /^(?:\d+\s*[A-Za-z]{1,2}\b\s*)+\*?$/

/** One long defect: `zone` = the `nombre` defects lie on one stretch, counted once. */
interface Long { nombre: number; longueurM: number; zone?: boolean }

/** The charter: 10 cm per ponctual defect, the length of a long one, once
 *  for a zone (one of 10 cm or less counts 10 cm per defect). */
function charte(ponctuels: number, longs: Long[]): DefautsLus {
  let nb = ponctuels
  let pts = ponctuels
  let longueur = 0
  for (const l of longs) {
    nb += l.nombre
    if (l.longueurM > BONIFICATION_PAR_DEFAUT_ML) longueur += (l.zone && l.nombre > 0 ? 1 : l.nombre) * l.longueurM
    else pts += l.nombre
  }
  return { nbDefauts: nb, bonificationMl: r2(pts * BONIFICATION_PAR_DEFAUT_ML + longueur) }
}

/** Reads the defects of a dyer's observation. Each comma / semicolon / « + »
 *  separated part counts as its leading number of defects (« 4 taches » = 4,
 *  « 1FC » = 1, « Tirelles » = 0: no number, not a counted defect); a run of
 *  TAD codes counts every number (« 2J 4V 5R » = 11). A part that carries a
 *  length (« aiguille/5m ») is a long defect: its count (1 when none is
 *  written) over that length, one zone (« 2 aig sur 1m50 » = 2, 1,50 m);
 *  « 3*2m » is 3 long defects of 2 m each. « cassures*4 » is 4. A leading
 *  « 2e choix » is not a count. Pure. */
export function lireDefauts(observation: string | null | undefined): DefautsLus {
  let ponctuels = 0
  const longs: Long[] = []
  // A comma between two digits is a decimal one (« /2,5m »), not a separator.
  for (const brut of (observation ?? '').split(/(?<!\d),|,(?!\d)|[;+\n]/)) {
    // « 1m50 » is 1,50 m.
    const part = brut.trim().replace(/^2\s*(?:e|è|ème|eme)\s+choix\b\s*/i, '').replace(/(\d+)\s*m\s*(\d{2})\b/gi, '$1,$2 m')
    if (!part) continue
    if (CODES_TAD.test(part)) {
      for (const c of part.matchAll(/(\d+)\s*[A-Za-z]/g)) ponctuels += Number(c[1])
      continue
    }
    const xa = MULTIPLE_APRES.exec(part)
    const x = xa ? [xa[0], xa[3], xa[1], xa[2]] : MULTIPLE.exec(part)
    const lg = x ? null : LONGUEUR.exec(part)
    const avant = lg ? part.slice(0, lg.index) : part
    // A count is a number followed by a word: a bare « 74,9 » (a length typed
    // in the wrong field) is not 74 defects.
    const m = /^\s*(\d+)\s*(?=[^\d\s.,])/.exec(avant)
    const long = x ? { n: Number(x[1]), l: x[2], u: x[3] } : lg ? { n: m ? Number(m[1]) : 1, l: lg[1], u: lg[2] } : null
    if (long) {
      const zone = !x && long.n > 1
      longs.push({ nombre: long.n, longueurM: Number(long.l.replace(',', '.')) / (long.u.toLowerCase() === 'cm' ? 100 : 1), ...(zone ? { zone } : {}) })
      continue
    }
    const fois = m ? null : MOT_FOIS.exec(part)
    if (fois) ponctuels += Number(fois[1])
    else if (m) ponctuels += Number(m[1])
  }
  return charte(ponctuels, longs)
}

/** Mirror of the API's `bonificationDesDefauts`: the charter applied to what
 *  Tricobot read off the BL (`defauts_ponctuels` / `defauts_longs` of a
 *  proposal, or a run's `defauts.longs` as stored: `longueur_m` or
 *  `longueurM`, and `zone`). null when it read none. */
export function bonificationDesDefauts(ponctuels: unknown, longs: unknown): DefautsLus | null {
  if (ponctuels == null && longs == null) return null
  const p = Number(ponctuels)
  return charte(
    Number.isFinite(p) && p > 0 ? Math.round(p) : 0,
    (Array.isArray(longs) ? longs : []).map((x) => {
      const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
      const n = Number(o.nombre ?? 1)
      const l = Number(String(o.longueur_m ?? o.longueurM ?? 0).replace(',', '.'))
      return { nombre: Number.isFinite(n) && n > 0 ? Math.round(n) : 1, longueurM: Number.isFinite(l) && l > 0 ? l : 0, zone: o.zone === true }
    }),
  )
}
