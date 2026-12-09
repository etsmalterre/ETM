// Mirror of apps/api/src/lib/bonification.ts `lireDefauts` (LIVA #1449): the
// reception form shows, as you type the dyer's observation, the defects and
// the bonification the API will record. The API stays the authority (it reads
// the observation again when nothing is typed). Change both, same tests.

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

/** TAD's codes, its BL's legend: B tache, V trou, J tricotage / tissage,
 *  R aiguille / chaîne, FC couture. « 2J 4V 5R » = 11 ponctual defects. */
const CODES_TAD = /^(?:\d+\s*[A-Za-z]{1,2}\b\s*)+\*?$/

/** Reads the defects of a dyer's observation. Each comma / semicolon / « + »
 *  separated part counts as its leading number of defects (« 4 taches » = 4,
 *  « 1FC » = 1, « Tirelles » = 0: no number, not a counted defect); a run of
 *  TAD codes counts every number (« 2J 4V 5R » = 11). A part that carries a
 *  length (« aiguille/5m ») is a long defect: its count (1 when none is
 *  written) and that length each; « 3*2m » is 3 long defects of 2 m each. A
 *  leading « 2e choix » is not a count. Pure. */
export function lireDefauts(observation: string | null | undefined): DefautsLus {
  let nb = 0
  let longueur = 0
  let ponctuels = 0
  // A comma between two digits is a decimal one (« /2,5m »), not a separator.
  for (const brut of (observation ?? '').split(/(?<!\d),|,(?!\d)|[;+\n]/)) {
    // « 1m50 » is 1,50 m.
    const part = brut.trim().replace(/^2\s*(?:e|è|ème|eme)\s+choix\b\s*/i, '').replace(/(\d+)\s*m\s*(\d{2})\b/gi, '$1,$2 m')
    if (!part) continue
    if (CODES_TAD.test(part)) {
      for (const c of part.matchAll(/(\d+)\s*[A-Za-z]/g)) { nb += Number(c[1]); ponctuels += Number(c[1]) }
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
      const n = long.n
      const l = Number(long.l.replace(',', '.')) / (long.u.toLowerCase() === 'cm' ? 100 : 1)
      nb += n
      // A « long » defect of 10 cm or less is a ponctual one for the charter.
      if (l > BONIFICATION_PAR_DEFAUT_ML) longueur += n * l
      else ponctuels += n
      continue
    }
    if (m) {
      const n = Number(m[1])
      nb += n
      ponctuels += n
    }
  }
  return { nbDefauts: nb, bonificationMl: r2(ponctuels * BONIFICATION_PAR_DEFAUT_ML + longueur) }
}

/** Mirror of the API's `bonificationDesDefauts`: the charter applied to what
 *  Tricobot read off the BL (`defauts_ponctuels` / `defauts_longs` of a
 *  proposal). null when it read none. */
export function bonificationDesDefauts(ponctuels: unknown, longs: unknown): DefautsLus | null {
  if (ponctuels == null && longs == null) return null
  const p = Number(ponctuels)
  let nb = Number.isFinite(p) && p > 0 ? Math.round(p) : 0
  let pts = nb
  let longueur = 0
  for (const x of Array.isArray(longs) ? longs : []) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    const n0 = Number(o.nombre ?? 1)
    const n = Number.isFinite(n0) && n0 > 0 ? Math.round(n0) : 1
    const l = Number(String(o.longueur_m ?? 0).replace(',', '.'))
    nb += n
    if (Number.isFinite(l) && l > BONIFICATION_PAR_DEFAUT_ML) longueur += n * l
    else pts += n
  }
  return { nbDefauts: nb, bonificationMl: r2(pts * BONIFICATION_PAR_DEFAUT_ML + longueur) }
}
