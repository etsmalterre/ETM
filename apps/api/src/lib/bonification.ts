// Bonification of a finished roll (LIVA #1449, decision Vincent 2026-12-09).
//
// The France Tissu Maille quality charter (« Charte qualité des tissus
// maille », défauts de tricotage / d'aspect) compensates each defect of a
// roll in length, the BONIFICATION:
//   - a ponctual defect, or a localised one up to 10 cm long: 10 cm;
//   - a localised defect longer than 10 cm: its length;
//   - each cut (coupe): 10 cm.
// MATEL applies exactly that on Simone Pérèle's rolls: over the 47 rolls it
// measured by hand (prod, 2026-12-09), net = brut − 10 cm × defects, and a
// defect written with its length (« aiguille/5m ») takes that length.
// A count before a length is ONE zone (Vincent 2026-12-11): « 2 aig sur 1m50 »
// = two needles side by side over the same 1,50 m: 2 defects, 1,50 m. A count
// times a length is distinct pieces: « 3*2m mal uni » = 3 defects, 6 m.
//
// The dyer writes the defects on its BL, each its own way: MATEL « 2 trous,
// 1aiguille/2m, 4 taches », TAD « 2J 4V 5R » (a legend at the foot of its
// BL), Bontemps in plain words. « Le modèle lit, le code vérifie »: Tricobot
// (BL Ennoblisseur) reads them into two figures per roll, the ponctual
// defects and the long ones with their length (`DefautsBl`), and this rule
// applies the charter (`bonificationDesDefauts`). A cut or a seam is a
// ponctual defect (MATEL counts « 1 coupe » as 1 in its tare, 10 cm).
// Until Tricobot hands those figures (and for a roll typed by hand),
// `lireDefauts` reads the observation text: right on MATEL's and TAD's
// formats, blind to plain words. The result is kept on the roll
// (`stock_fini.nb_defauts`, `stock_fini.bonification_ml`) where a person may
// correct it at the reception. Never a commercial gesture: « Ml non facturés » stay
// that (lib/ml-non-factures.ts). A client « facturé au net de bonification »
// (client.facture_net_bonification) is billed metrage − bonification; the
// roll's métrage stays its physical length.
//
// ⚠️ Mirrored in the web app (apps/web/src/lib/bonification.ts) for the
// reception form's live pre-fill: change both, same tests.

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

/** A count written after the defect's word, MATEL's other form: « cassures*4 »
 *  = 4 ponctual defects (a length after it is MULTIPLE / MULTIPLE_APRES). */
const MOT_FOIS = /^[^\d*×]*[^\d\s*×]\s*(?:[*×]|\s+x)\s*(\d+)$/i

/** TAD's codes, its BL's legend: B tache, V trou, J tricotage / tissage,
 *  R aiguille / chaîne, FC couture. « 2J 4V 5R » = 11 ponctual defects. */
const CODES_TAD = /^(?:\d+\s*[A-Za-z]{1,2}\b\s*)+\*?$/

/** Parts of an observation that are no defect, known as such: « Tirelles »,
 *  « avec pièce 3496/3 », a lone « * » (MATEL's and TAD's mark, no count). */
const PAS_UN_DEFAUT = /^(?:tirelles?|avec\s+pi[eè]ces?\b.*|\*)$/i

/** Reads the defects of a dyer's observation (`lireDefauts`), and says
 *  whether every part of it was understood (`complet`): a count and a word,
 *  a length, TAD's codes, or a known non-defect (« Tirelles »). A part in
 *  plain words (« Marbrures », « Traces noires »), or one that starts with a
 *  word (« tirelles 1 tache »), is not. Pure. */
export function analyserDefauts(observation: string | null | undefined): { defauts: DefautsBl; complet: boolean } {
  const defauts: DefautsBl = { ponctuels: 0, longs: [] }
  let complet = true
  // A comma between two digits is a decimal one (« /2,5m »), not a separator.
  for (const brut of (observation ?? '').split(/(?<!\d),|,(?!\d)|[;+\n]/)) {
    // « 1m50 » is 1,50 m.
    const part = brut.trim().replace(/^2\s*(?:e|è|ème|eme)\s+choix\b\s*/i, '').replace(/(\d+)\s*m\s*(\d{2})\b/gi, '$1,$2 m')
    if (!part) continue
    if (CODES_TAD.test(part)) {
      for (const c of part.matchAll(/(\d+)\s*[A-Za-z]/g)) defauts.ponctuels += Number(c[1])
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
      // « 2 aig sur 1m50 », « 2 passages TH/6m »: a count before a length is one zone.
      const zone = !x && long.n > 1
      // A figure before the length that is not the count: « tirelles 2 aig sur
      // 1m50 », « 5 TB dont 2/2m », « Trace noire à 5cm du bord/30m ».
      if (lg && /\d/.test(m ? avant.slice(m[0].length) : avant)) complet = false
      defauts.longs.push({ nombre: long.n, longueurM: Number(long.l.replace(',', '.')) / (long.u.toLowerCase() === 'cm' ? 100 : 1), ...(zone ? { zone } : {}) })
      continue
    }
    const fois = m ? null : MOT_FOIS.exec(part)
    if (fois) {
      defauts.ponctuels += Number(fois[1])
    } else if (m) {
      defauts.ponctuels += Number(m[1])
      // « 5J 1B 6V 11 »: a figure after the count is a form the rule does not know.
      if (/\d/.test(part.slice(m[0].length))) complet = false
    } else if (!PAS_UN_DEFAUT.test(part)) complet = false
  }
  return { defauts, complet }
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
  return bonificationDesDefauts(analyserDefauts(observation).defauts)
}

/** What Tricobot reads off a BL for one roll (BL Ennoblisseur, from v6). */
export interface DefautsBl {
  /** Ponctual or localised defects (taches, trous, coupes, coutures…). */
  ponctuels: number
  /** Long defects: how many, and their length, metres. `zone`: the `nombre`
   *  defects lie on one stretch of `longueurM` (« 2 aig sur 1m50 »), counted
   *  once; absent, each is its own piece of that length (« 3*2m », and every
   *  run stored before 2026-12-11). */
  longs: Array<{ nombre: number; longueurM: number; zone?: boolean }>
}

/** The charter applied to what Tricobot read: 10 cm per ponctual defect, the
 *  length of a long one, once for a zone (a « long » one of 10 cm or less
 *  counts 10 cm per defect). Pure. */
export function bonificationDesDefauts(d: DefautsBl): DefautsLus {
  let nb = Math.max(0, Math.round(d.ponctuels))
  let ponctuels = nb
  let longueur = 0
  for (const l of d.longs) {
    const n = Math.max(0, Math.round(l.nombre))
    nb += n
    if (l.longueurM > BONIFICATION_PAR_DEFAUT_ML) longueur += (l.zone && n > 0 ? 1 : n) * l.longueurM
    else ponctuels += n
  }
  return { nbDefauts: nb, bonificationMl: r2(ponctuels * BONIFICATION_PAR_DEFAUT_ML + longueur) }
}

/** Normalises the model's per-roll défauts, null when it gave none (a version
 *  before v6). Never throws. */
export function defautsDuModele(ponctuels: unknown, longs: unknown): DefautsBl | null {
  if (ponctuels == null && longs == null) return null
  const p = Number(ponctuels)
  const ls = Array.isArray(longs) ? longs : []
  return {
    ponctuels: Number.isFinite(p) && p > 0 ? Math.round(p) : 0,
    longs: ls.map((x) => {
      const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
      const n = Number(o.nombre ?? 1)
      const l = Number(String(o.longueur_m ?? o.longueurM ?? 0).replace(',', '.'))
      return { nombre: Number.isFinite(n) && n > 0 ? Math.round(n) : 1, longueurM: Number.isFinite(l) && l > 0 ? l : 0, ...(o.zone === true ? { zone: true } : {}) }
    }),
  }
}

export type SaisieBonification =
  | { ok: true; nbDefauts: number; bonificationMl: number }
  | { ok: false; message: string }

/** Validates what a person typed (or what the rule read) against the roll's
 *  length. Pure. */
export function validerBonification(nbDefauts: unknown, bonificationMl: unknown, metrage: number): SaisieBonification {
  const n = typeof nbDefauts === 'string' ? Number(nbDefauts.replace(',', '.')) : Number(nbDefauts)
  const b = typeof bonificationMl === 'string' ? Number(bonificationMl.replace(',', '.')) : Number(bonificationMl)
  if (!Number.isInteger(n) || n < 0) return { ok: false, message: 'Le nombre de défauts doit être un entier positif ou nul.' }
  if (!Number.isFinite(b) || b < 0) return { ok: false, message: 'La bonification doit être un nombre positif ou nul.' }
  const bonif = r2(b)
  if (metrage > 0 && bonif >= r2(metrage)) {
    return { ok: false, message: `La bonification (${bonif} Ml) doit rester inférieure au métrage du rouleau (${r2(metrage)} Ml).` }
  }
  return { ok: true, nbDefauts: n, bonificationMl: bonif }
}

/** Net length of a roll: its length less its bonification. Pure. */
export function metrageNet(metrage: number, bonificationMl: number): number {
  const m = Number(metrage) || 0
  return r2(Math.max(m - Math.max(Number(bonificationMl) || 0, 0), 0))
}

/** Net weight by the rule of three on the roll's length (Vincent
 *  2026-12-09: poids × net ÷ brut). Pure. */
export function poidsNet(poids: number, metrage: number, net: number): number {
  const p = Number(poids) || 0
  const m = Number(metrage) || 0
  if (m <= 0) return r2(p)
  return r2((p * (Number(net) || 0)) / m)
}

/** What a reception writes on a roll: the typed figures when a person gave
 *  both (validated), the dyer's observation read by the charter otherwise.
 *  A reading that would swallow the whole roll keeps the count and no
 *  length (a typo in the observation, never a roll billed nothing). Pure. */
export function bonificationReception(
  saisie: { nb_defauts?: number | null; bonification_ml?: number | null },
  observation: string | null | undefined,
  metrage: number,
  /** What Tricobot read, when it did: it wins over the text. */
  defauts: DefautsBl | null = null,
): SaisieBonification {
  if (saisie.nb_defauts != null && saisie.bonification_ml != null) {
    return validerBonification(saisie.nb_defauts, saisie.bonification_ml, metrage)
  }
  const lu = defauts ? bonificationDesDefauts(defauts) : lireDefauts(observation)
  const v = validerBonification(lu.nbDefauts, lu.bonificationMl, metrage)
  return v.ok ? v : { ok: true, nbDefauts: lu.nbDefauts, bonificationMl: 0 }
}
